import { CityView, type CameraPreset } from './three/CityView';
import { SimulationEngine, baselineParams } from './sim/engine';
import { TimelineHistory } from './sim/history';
import { runDeterminismChecks } from './sim/selfcheck';
import type { FrameSnapshot, Metrics, SimParams } from './sim/types';
import { exportEventsJsonl, exportMetricsCsv, exportParamsJson } from './export/exporters';

const DEFAULT_PARAMS: SimParams = {
  rain: 80,
  impervious: 70,
  greenRoof: 18,
  permeable: 12,
  tanks: 1
};
const FIXED_DT = 0.25;
const SEED = 20261222;

interface MetricCardRefs {
  value: HTMLElement;
  delta: HTMLElement;
  spark: HTMLCanvasElement;
}

const METRIC_CONFIG = [
  { key: 'floodedArea', label: '积水面积', unit: 'm²', scale: 1, decimals: 0, good: 'down' },
  { key: 'maxDepth', label: '最大水深', unit: 'cm', scale: 100, decimals: 1, good: 'down' },
  { key: 'efficiency', label: '道路通行效率', unit: '%', scale: 100, decimals: 1, good: 'up' },
  { key: 'energy', label: '区域能耗指数', unit: '', scale: 1, decimals: 0, good: 'down' }
] as const;

function formatTime(minutes: number): string {
  const totalSeconds = Math.max(0, Math.round(minutes * 60));
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

export class TideCityApp {
  private view: CityView;
  private current: SimulationEngine;
  private baseline: SimulationEngine;
  private currentHistory = new TimelineHistory();
  private baselineHistory = new TimelineHistory();

  private params: SimParams = { ...DEFAULT_PARAMS };
  private playing = true;
  private compareMode = false;
  private replayMode = false;
  private replayTime = 0;
  private lastFrameIndex = -1;
  private accumulator = 0;
  private sampleAccumulator = 0;
  private lastUiUpdate = 0;
  private lastEventId = 0;
  private frameAverage = 16;
  private lowQualityApplied = false;

  private metricRefs: Partial<Record<(typeof METRIC_CONFIG)[number]['key'], MetricCardRefs>> = {};
  private causalSteps: Record<string, HTMLElement> = {};
  private compareDivider: HTMLDivElement;
  private stageRoot: HTMLElement;

  private rafId = 0;
  private lastRafTime = performance.now();
  private resizeObserver: ResizeObserver;

  constructor(private stage: HTMLElement) {
    this.stageRoot = document.getElementById('stage') ?? stage;
    this.current = new SimulationEngine(SEED, this.params);
    this.baseline = new SimulationEngine(SEED, baselineParams(this.params));

    this.view = new CityView(stage, this.current.layout);
    this.compareDivider = document.createElement('div');
    this.compareDivider.className = 'compare-divider hidden';
    stage.appendChild(this.compareDivider);

    this.buildMetricCards();
    this.cacheCausalSteps();
    this.bindUi();
    this.syncControlValues();
    this.currentHistory.push(this.current);
    this.baselineHistory.push(this.baseline);
    if (!new URLSearchParams(window.location.search).get('shot')) {
      this.advance(6);
    }
    this.updateAllUi(true);

    this.resizeObserver = new ResizeObserver(() => this.view.resize());
    this.resizeObserver.observe(stage);

    this.view.onBuildingClick = (id) => this.showBuildingInfo(id);
    this.rafId = requestAnimationFrame(this.loop);

    this.handleUrlHooks();
  }

  private $<T extends HTMLElement = HTMLElement>(id: string): T {
    const el = document.getElementById(id);
    if (!el) throw new Error(`缺少页面元素：#${id}`);
    return el as T;
  }

  private buildMetricCards(): void {
    const grid = this.$('metricGrid');
    grid.innerHTML = '';
    for (const cfg of METRIC_CONFIG) {
      const card = document.createElement('div');
      card.className = `metric-card${cfg.key === 'energy' ? ' wide' : ''}`;
      card.innerHTML = `
        <div class="metric-label"><span>${cfg.label}</span><span class="metric-unit">${cfg.unit}</span></div>
        <div class="metric-value">--<small>${cfg.unit}</small></div>
        <div class="metric-delta">等待模拟数据</div>
        <canvas class="spark" width="260" height="60"></canvas>
      `;
      grid.appendChild(card);
      this.metricRefs[cfg.key] = {
        value: card.querySelector('.metric-value') as HTMLElement,
        delta: card.querySelector('.metric-delta') as HTMLElement,
        spark: card.querySelector('canvas') as HTMLCanvasElement
      };
    }
  }

  private cacheCausalSteps(): void {
    document.querySelectorAll<HTMLElement>('#causalChain [data-step]').forEach((el) => {
      this.causalSteps[el.dataset.step!] = el;
    });
  }

  private bindUi(): void {
    const sliderIds: Array<keyof SimParams> = ['rain', 'impervious', 'greenRoof', 'permeable', 'tanks'];
    for (const key of sliderIds) {
      const input = this.$<HTMLInputElement>(key);
      input.addEventListener('input', () => {
        this.params[key] = key === 'tanks' ? Number(input.value) : Number(input.value);
        this.syncControlValues();
        this.applyParams();
      });
    }

    this.$('oneClickBtn').addEventListener('click', () => {
      this.params.greenRoof = 68;
      this.params.permeable = 56;
      this.params.tanks = 5;
      this.syncControlValues();
      this.applyParams();
      this.toast('已应用推荐海绵方案：绿色屋顶 68%、透水铺装 56%、调蓄池 5 座。', 'good');
    });

    this.$('compareBtn').addEventListener('click', () => this.toggleCompare());
    this.$('resetTopBtn').addEventListener('click', () => this.resetSimulation());
    this.$('resetSimBtn').addEventListener('click', () => this.resetSimulation());
    this.$('playBtn').addEventListener('click', () => this.togglePlay());
    this.$('replay30Btn').addEventListener('click', () => this.startReplay30());
    this.$('timeRange').addEventListener('input', (e) => this.scrubTimeline(Number((e.target as HTMLInputElement).value)));
    this.$('speedSelect').addEventListener('change', () => {});

    document.querySelectorAll<HTMLButtonElement>('[data-camera]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('[data-camera]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.view.setCameraPreset(btn.dataset.camera as CameraPreset);
      });
    });

    this.$('closeBuildingCard').addEventListener('click', () => this.$('buildingCard').classList.add('hidden'));
    this.$('closeSelfcheck').addEventListener('click', () => this.$('selfcheckCard').classList.add('hidden'));

    this.$('exportParamsBtn').addEventListener('click', () => {
      exportParamsJson(this.params, SEED);
      this.toast('场景参数 JSON 已导出。', 'good');
    });
    this.$('exportCsvBtn').addEventListener('click', () => {
      exportMetricsCsv(this.current);
      this.toast('指标 CSV 已导出。', 'good');
    });
    this.$('exportEventsBtn').addEventListener('click', () => {
      exportEventsJsonl(this.current);
      this.toast('事件 JSONL 已导出。', 'good');
    });
    this.$('selfCheckBtn').addEventListener('click', () => this.runSelfCheck());
  }

  private syncControlValues(): void {
    (this.$('rain') as HTMLInputElement).value = String(this.params.rain);
    (this.$('impervious') as HTMLInputElement).value = String(this.params.impervious);
    (this.$('greenRoof') as HTMLInputElement).value = String(this.params.greenRoof);
    (this.$('permeable') as HTMLInputElement).value = String(this.params.permeable);
    (this.$('tanks') as HTMLInputElement).value = String(this.params.tanks);
    this.$('rainValue').textContent = `${this.params.rain}%`;
    this.$('imperviousValue').textContent = `${this.params.impervious}%`;
    this.$('greenRoofValue').textContent = `${this.params.greenRoof}%`;
    this.$('permeableValue').textContent = `${this.params.permeable}%`;
    this.$('tanksValue').textContent = `${this.params.tanks} 座`;
  }

  private applyParams(): void {
    this.current.setParams(this.params);
    this.baseline.setParams(baselineParams(this.params));
    if (this.compareMode) this.updateCompareConclusion();
  }

  private resetSimulation(): void {
    this.params = { ...DEFAULT_PARAMS };
    this.syncControlValues();
    this.current.reset(this.params);
    this.baseline.reset(baselineParams(this.params));
    this.currentHistory.clear();
    this.baselineHistory.clear();
    this.currentHistory.push(this.current);
    this.baselineHistory.push(this.baseline);
    this.playing = true;
    this.replayMode = false;
    this.replayTime = 0;
    this.lastFrameIndex = -1;
    this.accumulator = 0;
    this.sampleAccumulator = 0;
    this.lastEventId = 0;
    this.$('eventList').innerHTML = '';
    this.$('playBtn').textContent = '暂停';
    this.$('timelineCaption').textContent = '实时推演中 · 时间轴保留最近过程，可拖动回放';
    (this.$('timeRange') as HTMLInputElement).value = '1000';
    this.updateAllUi(true);
    this.toast('已重置到默认降雨情景。', 'info');
  }

  private togglePlay(): void {
    if (this.playing) {
      this.playing = false;
      this.$('playBtn').textContent = '继续';
      this.$('timelineCaption').textContent = this.replayMode ? '回放已暂停，可拖动时间轴。' : '模拟已暂停，可旋转视角或拖动时间轴。';
      return;
    }

    this.playing = true;
    this.$('playBtn').textContent = '暂停';
    if (this.replayMode) {
      const end = this.currentHistory.end();
      if (this.replayTime >= end - 0.05) {
        this.resumeLiveFromReplay();
      } else {
        this.$('timelineCaption').textContent = '正在回放历史过程。';
      }
    } else {
      this.$('timelineCaption').textContent = '实时推演中 · 时间轴保留最近过程，可拖动回放';
    }
  }

  private resumeLiveFromReplay(): void {
    this.replayMode = false;
    this.playing = true;
    this.accumulator = 0;
    this.sampleAccumulator = 0;
    this.lastFrameIndex = -1;
    (this.$('timeRange') as HTMLInputElement).value = '1000';
    this.$('timelineCaption').textContent = '已从回放位置继续推演。';
    this.$('playBtn').textContent = '暂停';
  }

  private startReplay30(): void {
    if (this.currentHistory.frames.length < 2) {
      this.toast('暂无可回放的历史，请先运行一段降雨过程。', 'warn');
      return;
    }
    this.replayMode = true;
    this.playing = true;
    this.lastFrameIndex = -1;
    const end = this.currentHistory.end();
    this.replayTime = Math.max(this.currentHistory.start(), end - 30);
    this.$('playBtn').textContent = '暂停';
    this.$('timelineCaption').textContent = '30 秒关键过程回放中，拖动时间轴可定位。';
    this.restoreReplayAt(this.replayTime);
  }

  private scrubTimeline(ratio1000: number): void {
    if (this.currentHistory.frames.length < 2) return;
    this.playing = false;
    this.replayMode = true;
    this.lastFrameIndex = -1;
    const start = this.currentHistory.start();
    const end = this.currentHistory.end();
    this.replayTime = start + (ratio1000 / 1000) * (end - start);
    this.$('playBtn').textContent = '继续';
    this.$('timelineCaption').textContent = '已定位到历史时刻，点击继续可从此刻推演。';
    this.restoreReplayAt(this.replayTime);
  }

  private restoreFrame(engine: SimulationEngine, frame: FrameSnapshot | undefined): void {
    if (!frame) return;
    engine.restoreDepthSnapshot(frame.depth);
    engine.riverLevel = frame.riverLevel;
    engine.tankVolume.set(frame.tankVolume);
    engine.trafficClock = frame.trafficClock;
    engine.time = frame.t;
    engine.metrics = { ...frame.metrics };
  }

  private restoreReplayAt(time: number): void {
    const ci = this.currentHistory.nearestIndex(time);
    const bi = this.baselineHistory.nearestIndex(time);
    const cf = this.currentHistory.frames[ci];
    const bf = this.baselineHistory.frames[bi] ?? this.baselineHistory.frames[ci];
    this.restoreFrame(this.current, cf);
    this.restoreFrame(this.baseline, bf);
    this.lastFrameIndex = ci;
    this.updateAllUi(false, cf, bf);
  }

  private toggleCompare(force?: boolean): void {
    this.compareMode = force ?? !this.compareMode;
    this.$('compareOverlay').classList.toggle('hidden', !this.compareMode);
    this.stageRoot.classList.toggle('comparing', this.compareMode);
    this.compareDivider.classList.toggle('hidden', !this.compareMode);
    this.view.setLabelsVisible(!this.compareMode);
    const btn = this.$('compareBtn');
    btn.classList.toggle('active', this.compareMode);
    btn.textContent = this.compareMode ? '退出干预前 / 后分屏' : '进入干预前 / 后分屏';
    if (this.compareMode) {
      this.updateCompareConclusion();
      this.toast('左侧为无海绵措施基线，右侧为当前方案；两侧降雨与随机序列一致。', 'info');
    }
  }

  private updateCompareConclusion(): void {
    const m = this.current.metrics;
    const b = this.baseline.metrics;
    const depthReduction = b.maxDepth > 0.02 ? clamp((1 - m.maxDepth / b.maxDepth) * 100, -999, 100) : 0;
    const areaReduction = b.floodedArea > 1 ? clamp((1 - m.floodedArea / b.floodedArea) * 100, -999, 100) : 0;
    const efficiencyGain = (m.efficiency - b.efficiency) * 100;
    const energyReduction = b.energy > 1 ? clamp((1 - m.energy / b.energy) * 100, -999, 100) : 0;

    const hasMeasure = this.params.greenRoof + this.params.permeable + this.params.tanks > 0;
    const conclusion = this.$('compareConclusion');
    if (!hasMeasure) {
      conclusion.textContent = '当前干预后方案尚未启用海绵措施，点击“一键生成海绵方案”查看差异。';
      return;
    }
    if (b.maxDepth < 0.05 && m.maxDepth < 0.05) {
      conclusion.textContent = '当前降雨尚小，差异会在径流汇集和低洼积水出现后更加明显。';
      return;
    }
    conclusion.textContent = `相同降雨下：最大水深约降低 ${Math.max(0, depthReduction).toFixed(0)}%，积水面积减少 ${Math.max(0, areaReduction).toFixed(0)}%，通行效率变化 ${efficiencyGain >= 0 ? '+' : ''}${efficiencyGain.toFixed(1)} 个百分点，能耗指数约下降 ${Math.max(0, energyReduction).toFixed(0)}%。`;
  }

  private showBuildingInfo(id: number): void {
    const b = this.current.layout.buildings[id];
    if (!b) return;
    const typeName = b.type === 0 ? '低层住宅' : b.type === 1 ? '商业街区' : '高层办公';
    const green = b.roofType === 0 && b.greenRank <= this.params.greenRoof / 100;
    const { ix, iz } = this.current.cellAtWorld(b.x, b.z) ?? { ix: 0, iz: 0 };
    const cell = iz * this.current.layout.n + ix;
    const imperv = this.current.imperv[cell] ?? 0;
    const depth = this.current.depth[cell] ?? 0;

    this.$('buildingTitle').textContent = `${typeName} #${id + 1}`;
    this.$('buildingBody').innerHTML = `
      <div class="info-grid">
        <div class="info-row"><span>建筑高度</span><b>${b.h.toFixed(1)} m</b></div>
        <div class="info-row"><span>屋顶形式</span><b>${b.roofType === 1 ? '坡屋顶' : green ? '绿色屋顶' : '普通平屋顶'}</b></div>
        <div class="info-row"><span>当前径流系数</span><b>${(imperv * 100).toFixed(0)}%</b></div>
        <div class="info-row"><span>楼前积水</span><b>${(depth * 100).toFixed(1)} cm</b></div>
        <div class="info-row"><span>汇流状态</span><b>${depth > 0.12 ? '受积水影响' : '排水基本正常'}</b></div>
      </div>
    `;
    this.$('buildingCard').classList.remove('hidden');
  }

  private toast(message: string, level: 'info' | 'warn' | 'danger' | 'good' = 'info'): void {
    const stack = this.$('toastStack');
    const el = document.createElement('div');
    el.className = `toast ${level}`;
    el.textContent = message;
    stack.appendChild(el);
    while (stack.children.length > 4) stack.firstElementChild?.remove();
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(8px)';
      setTimeout(() => el.remove(), 260);
    }, 4200);
  }

  private appendEvents(): void {
    const list = this.$('eventList');
    const fresh = this.current.events.filter((e) => e.id > this.lastEventId);
    for (const e of fresh) {
      this.lastEventId = Math.max(this.lastEventId, e.id);
      const item = document.createElement('div');
      item.className = `event-item ${e.level === 'danger' ? 'danger' : e.level === 'warn' ? 'warn' : e.level === 'good' ? 'good' : ''}`;
      item.innerHTML = `<span class="event-time">${formatTime(e.t)}</span>${e.message}`;
      list.prepend(item);
      while (list.children.length > 40) list.lastElementChild?.remove();

      if (e.level === 'danger' || e.level === 'warn') this.toast(e.message, e.level);
    }
  }

  private updateCausalChain(m: Metrics): void {
    let stage = 'rain';
    if (m.energy > 118 || m.efficiency < 0.62) stage = 'energy';
    else if (m.efficiency < 0.84 || m.maxDepth > 0.12) stage = 'traffic';
    else if (m.maxDepth > 0.055) stage = 'pond';
    else if (m.riverLevel > -0.30) stage = 'river';
    else if (m.runoff > 1.2 || this.params.rain > 42) stage = 'runoff';

    for (const [key, el] of Object.entries(this.causalSteps)) {
      el.classList.toggle('active', key === stage);
      el.classList.toggle('danger', ['pond', 'traffic', 'energy'].includes(key) && key === stage);
    }

    const text = this.$('causalText');
    if (this.params.tanks > 0 && m.tankStored > 5) {
      text.textContent = `调蓄池正在收纳峰值雨水（${m.tankStored.toFixed(0)} m³），河道顶托和道路积水得到缓冲；峰值过后将缓慢释放。`;
    } else if (m.maxDepth > 0.22) {
      text.textContent = '低洼路口积水较深，车辆通行效率快速下降；拥堵和排水泵运行共同推高区域能耗指数。';
    } else if (m.maxDepth > 0.08) {
      text.textContent = '雨水已在低洼路网汇集，道路开始减速。增大透水铺装、绿色屋顶或调蓄能力可削减积水峰值。';
    } else if (m.riverLevel > -0.28) {
      text.textContent = '河道水位偏高，雨水口排水受到顶托，管网余量正在减少。';
    } else if (this.params.rain > 45) {
      text.textContent = '强降雨正在增加地表径流，不透水比例越高，汇流速度越快。';
    } else {
      text.textContent = '当前排水系统运行平稳。提高降雨强度或减少海绵设施，可观察完整因果链。';
    }
  }

  private drawSpark(canvas: HTMLCanvasElement, values: number[], color: string): void {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    if (values.length < 2) return;

    const min = Math.min(...values);
    const max = Math.max(...values);
    const range = Math.max(0.0001, max - min);
    const pad = 5;

    const gradient = ctx.createLinearGradient(0, 0, 0, h);
    gradient.addColorStop(0, `${color}55`);
    gradient.addColorStop(1, `${color}00`);

    ctx.beginPath();
    values.forEach((v, i) => {
      const x = pad + (i / (values.length - 1)) * (w - pad * 2);
      const y = h - pad - ((v - min) / range) * (h - pad * 2);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.2;
    ctx.lineJoin = 'round';
    ctx.stroke();

    ctx.lineTo(w - pad, h);
    ctx.lineTo(pad, h);
    ctx.closePath();
    ctx.fillStyle = gradient;
    ctx.fill();
  }

  private updateMetrics(m: Metrics, bm: Metrics, frames: FrameSnapshot[]): void {
    for (const cfg of METRIC_CONFIG) {
      const refs = this.metricRefs[cfg.key];
      if (!refs) continue;
      const raw = m[cfg.key] as number;
      const display = raw * cfg.scale;
      refs.value.innerHTML = `${display.toFixed(cfg.decimals)}<small>${cfg.unit}</small>`;

      const baseRaw = bm[cfg.key] as number;
      let delta = '';
      let cls = 'metric-delta';
      if (cfg.key === 'efficiency') {
        const pp = (raw - baseRaw) * 100;
        if (Math.abs(pp) < 0.4) delta = '与无措施基线接近';
        else {
          delta = `较无措施 ${pp >= 0 ? '+' : ''}${pp.toFixed(1)} 个百分点`;
          cls += pp > 0 ? ' good' : ' bad';
        }
      } else {
        if (baseRaw > 0.01) {
          const pct = (1 - raw / baseRaw) * 100;
          if (Math.abs(pct) < 2) delta = '与无措施基线接近';
          else {
            delta = `较无措施 ${pct >= 0 ? '降低' : '增加'} ${Math.abs(pct).toFixed(0)}%`;
            cls += pct >= 0 ? ' good' : ' bad';
          }
        } else {
          delta = '基线暂未形成明显峰值';
        }
      }
      refs.delta.className = cls;
      refs.delta.textContent = delta;

      const series = frames.slice(-90).map((f) => (f.metrics[cfg.key] as number) * cfg.scale);
      const color = cfg.good === 'up' ? '#58d68d' : cfg.key === 'energy' ? '#ffd166' : '#65d8ff';
      this.drawSpark(refs.spark, series, color);
    }

    this.$('simClock').textContent = formatTime(m.t);
    this.$('riverValue').textContent = `${m.riverLevel.toFixed(2)} m`;
    const riverPct = clamp(((m.riverLevel + 1.35) / 1.75) * 100, 4, 100);
    (this.$('riverBar') as HTMLElement).style.width = `${riverPct}%`;
    const riverState = this.$('riverState');
    if (m.riverLevel > -0.12) {
      riverState.textContent = '高水位顶托';
      riverState.className = 'status-pill danger';
    } else if (m.riverLevel > -0.32) {
      riverState.textContent = '水位偏高';
      riverState.className = 'status-pill warn';
    } else {
      riverState.textContent = '水位平稳';
      riverState.className = 'status-pill';
    }

    this.$('tankValue').textContent = `${m.tankStored.toFixed(0)} / ${m.tankCapacity.toFixed(0)} m³`;
    const tankPct = m.tankCapacity > 0 ? clamp((m.tankStored / m.tankCapacity) * 100, 2, 100) : 0;
    (this.$('tankBar') as HTMLElement).style.width = `${tankPct}%`;

    this.updateCausalChain(m);
    if (this.compareMode) this.updateCompareConclusion();
  }

  private updateTimelineUi(): void {
    const history = this.currentHistory;
    if (history.frames.length < 2) return;
    const start = history.start();
    const end = history.end();
    this.$('timeStart').textContent = `-${formatTime(end - start)}`;
    this.$('timeEnd').textContent = formatTime(end);

    if (!this.replayMode) {
      this.$('timeCurrent').textContent = formatTime(this.current.time);
      (this.$('timeRange') as HTMLInputElement).value = '1000';
    } else {
      this.$('timeCurrent').textContent = formatTime(this.replayTime);
      const ratio = (this.replayTime - start) / Math.max(0.001, end - start);
      (this.$('timeRange') as HTMLInputElement).value = String(clamp(ratio, 0, 1) * 1000);
    }
  }

  private updateAllUi(force = false, replayCurrent?: FrameSnapshot, replayBaseline?: FrameSnapshot): void {
    const now = performance.now();
    if (!force && now - this.lastUiUpdate < 90) return;
    this.lastUiUpdate = now;

    const cf = replayCurrent ?? this.currentHistory.frames[this.currentHistory.frames.length - 1];
    const bf = replayBaseline ?? this.baselineHistory.frames[this.baselineHistory.frames.length - 1];
    const m = cf?.metrics ?? this.current.metrics;
    const bm = bf?.metrics ?? this.baseline.metrics;
    this.updateMetrics(m, bm, this.currentHistory.frames);
    this.updateTimelineUi();
    this.appendEvents();
  }

  private loop = (now: number): void => {
    this.rafId = requestAnimationFrame(this.loop);
    const rawDt = Math.min(0.08, (now - this.lastRafTime) / 1000);
    this.lastRafTime = now;
    this.frameAverage = this.frameAverage * 0.96 + rawDt * 1000 * 0.04;

    if (!this.lowQualityApplied && this.frameAverage > 24 && now > 5000) {
      this.lowQualityApplied = true;
      this.view.setQuality(false);
    }

    const speed = Number((this.$('speedSelect') as HTMLSelectElement).value);

    if (this.playing && !this.replayMode) {
      this.accumulator += rawDt * speed;
      let steps = 0;
      while (this.accumulator >= FIXED_DT && steps < 24) {
        this.current.step(FIXED_DT);
        this.baseline.step(FIXED_DT);
        this.accumulator -= FIXED_DT;
        steps++;
      }
      this.sampleAccumulator += rawDt;
      if (this.sampleAccumulator >= 0.1) {
        this.sampleAccumulator = 0;
        this.currentHistory.push(this.current);
        this.baselineHistory.push(this.baseline);
      }
      this.updateAllUi();
    }

    if (this.playing && this.replayMode) {
      this.replayTime += rawDt * speed;
      const end = this.currentHistory.end();
      if (this.replayTime >= end) {
        this.replayTime = end;
        this.playing = false;
        this.$('playBtn').textContent = '继续';
        this.$('timelineCaption').textContent = '回放结束，点击继续可从该时刻恢复推演。';
      }
      const index = this.currentHistory.nearestIndex(this.replayTime);
      if (index !== this.lastFrameIndex) {
        this.restoreReplayAt(this.replayTime);
        this.lastFrameIndex = index;
      }
      this.updateTimelineUi();
    }

    if (this.compareMode) {
      this.view.renderSplit(this.baseline, this.current);
    } else {
      this.view.renderSingle(this.current);
    }
  };

  runSelfCheck(): void {
    const card = this.$('selfcheckCard');
    const result = this.$('selfcheckResult');
    card.classList.remove('hidden');
    result.textContent = '正在使用相同种子和脚本化操作连续运行 3 次…';
    requestAnimationFrame(() => {
      const r = runDeterminismChecks(SEED, 3);
      result.textContent = [
        r.pass ? '✅ 自检通过：三次关键指标哈希完全一致。' : '❌ 自检失败：检测到结果不一致。',
        `种子：${r.seed}`,
        ...r.runs.map((x, i) => `第 ${i + 1} 次：${x.hash}｜时长 ${x.finalTime.toFixed(1)} min｜最大水深 ${(x.maxDepth * 100).toFixed(1)} cm`),
        r.message
      ].join('\n');
    });
  }

  /** 自动化截图与演示脚本使用的确定性快进接口。 */
  advance(minutes: number): void {
    const steps = Math.max(1, Math.round(minutes / FIXED_DT));
    for (let i = 0; i < steps; i++) {
      this.current.step(FIXED_DT);
      this.baseline.step(FIXED_DT);
      if (i % 4 === 0) {
        this.currentHistory.push(this.current);
        this.baselineHistory.push(this.baseline);
      }
    }
    this.updateAllUi(true);
  }

  setScenario(patch: Partial<SimParams>): void {
    Object.assign(this.params, patch);
    this.syncControlValues();
    this.applyParams();
  }

  setCompare(v: boolean): void {
    if (v !== this.compareMode) this.toggleCompare(v);
  }

  camera(name: CameraPreset): void {
    this.view.setCameraPreset(name);
  }

  private handleUrlHooks(): void {
    const url = new URL(window.location.href);
    if (url.searchParams.get('selfcheck') === '1') {
      setTimeout(() => this.runSelfCheck(), 500);
    }

    const shot = url.searchParams.get('shot');
    if (!shot) return;

    setTimeout(() => {
      if (shot === 'panorama') {
        this.setScenario({ rain: 0, impervious: 62, greenRoof: 24, permeable: 18, tanks: 2 });
        this.advance(2);
        this.camera('panorama');
      } else if (shot === 'rain') {
        this.setScenario({ rain: 92, impervious: 82, greenRoof: 0, permeable: 0, tanks: 0 });
        this.advance(8);
        this.camera('panorama');
      } else if (shot === 'flood') {
        this.setScenario({ rain: 94, impervious: 84, greenRoof: 0, permeable: 0, tanks: 0 });
        for (let i = 0; i < 120; i++) {
          this.advance(0.25);
          if (this.current.metrics.maxDepth > 0.24) break;
        }
        this.camera('top');
      } else if (shot === 'intervention' || shot === 'compare') {
        this.setScenario({ rain: 94, impervious: 84, greenRoof: 72, permeable: 58, tanks: 5 });
        this.advance(26);
        this.camera(shot === 'compare' ? 'top' : 'panorama');
        if (shot === 'compare') this.setCompare(true);
      }
      this.playing = false;
      this.$('playBtn').textContent = '继续';
      (window as unknown as { __SHOT_READY__?: boolean }).__SHOT_READY__ = true;
    }, 300);
  }
}
