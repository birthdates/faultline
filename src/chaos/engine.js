/**
 * Declarative Chaos & Fault-Injection Scheduler.
 * Executes timed actions against the cluster and virtual network fabric.
 */
export class ChaosScheduler {
  /**
   * @param {Array<object>} actions
   * @param {import('../core/event-log.js').EventLog} eventLog
   */
  constructor(actions = [], eventLog) {
    this.actions = actions
      .map((a, idx) => ({ ...a, _id: idx, _executed: false }))
      .sort((a, b) => a.tick - b.tick);
    this.eventLog = eventLog;
    this.applied = [];
  }

  /**
   * Runs all scheduled chaos actions due at `tick`.
   */
  applyTick(tick, { cluster, network }) {
    for (const action of this.actions) {
      if (action._executed || action.tick > tick) continue;
      if (action.tick === tick) {
        this.executeAction(tick, action, { cluster, network });
        action._executed = true;
        this.applied.push({ tick, ...action });
      }
    }
  }

  /**
   * Immediately executes a single chaos action (also used by interactive Studio UI).
   */
  executeAction(tick, action, { cluster, network }) {
    switch (action.type) {
      case 'partition':
        network.applyPartition(action.groups, tick);
        break;
      case 'heal':
      case 'heal_all':
        network.healAll(tick);
        break;
      case 'crash':
        cluster.crashNode(tick, action.node);
        break;
      case 'restart':
        cluster.restartNode(tick, action.node);
        break;
      case 'pause':
        cluster.pauseNode(tick, action.node);
        break;
      case 'resume':
        cluster.resumeNode(tick, action.node);
        break;
      case 'clock_skew':
        cluster.setClockSkew(tick, action.node, action.skew ?? 0);
        break;
      case 'set_link':
        network.setLinkPolicy(action.from, action.to, action.policy ?? {}, action.symmetric ?? true);
        this.eventLog.record({
          tick,
          category: 'chaos',
          kind: 'set_link',
          from: action.from,
          to: action.to,
          summary: `Link policy ${action.from}<->${action.to}: ${JSON.stringify(action.policy)}`,
        });
        break;
      case 'global_fault':
        network.setGlobalPolicy(action.policy ?? {});
        this.eventLog.record({
          tick,
          category: 'chaos',
          kind: 'global_fault',
          summary: `Global fault profile updated: ${JSON.stringify(action.policy)}`,
        });
        break;
      case 'client_write':
        cluster.clientWrite(tick, action.command, action.node ?? null);
        break;
      case 'client_read':
        if (typeof cluster.clientRead === 'function') {
          cluster.clientRead(tick, action.key ?? null);
        }
        break;
      case 'spike_traffic':
        if (typeof cluster.triggerTrafficSpike === 'function') {
          cluster.triggerTrafficSpike(tick, action.duration ?? 20);
        }
        break;
      case 'upstream_degrade':
        if (typeof cluster.setUpstreamErrorRate === 'function') {
          cluster.setUpstreamErrorRate(tick, action.rate ?? 0.7);
        }
        break;
      default:
        break;
    }
  }

  getUpcoming(tick, limit = 8) {
    return this.actions
      .filter((a) => !a._executed && a.tick >= tick)
      .slice(0, limit)
      .map(({ _id, _executed, ...rest }) => rest);
  }
}
