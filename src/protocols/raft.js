/**
 * Raft Consensus Protocol Simulator.
 * Implements:
 *  - Leader election with randomized timeouts & term monotonicity
 *  - Log replication with prevLogIndex/prevLogTerm consistency checks
 *  - Conflict backtracking and safe commitment on majority quorum
 *  - Durable state across crashes, stop-the-world GC pauses, and clock skew
 */
export class RaftCluster {
  /**
   * @param {object} options
   * @param {string[]} options.nodes
   * @param {import('../core/network.js').VirtualNetwork} options.network
   * @param {import('../core/rng.js').SeededRNG} options.rng
   * @param {import('../core/event-log.js').EventLog} options.eventLog
   * @param {object} [options.config]
   */
  constructor({ nodes, network, rng, eventLog, config = {} }) {
    this.protocol = 'raft';
    this.nodeIds = [...nodes];
    this.network = network;
    this.rng = rng;
    this.eventLog = eventLog;
    this.config = {
      electionTimeoutMin: config.electionTimeoutMin ?? 16,
      electionTimeoutMax: config.electionTimeoutMax ?? 30,
      heartbeatInterval: config.heartbeatInterval ?? 6,
    };

    /** @type {Map<string, object>} */
    this.nodes = new Map();
    /** @type {Array<{id: string, command: string, submittedTick: number, committedTick: number|null, status: string, leaderId: string, term: number, index: number}>} */
    this.clientRequests = [];
    /** @type {Map<number, {term: number, leaderId: string, index: number, command: string}>} */
    this.committedHistory = new Map();
    /** @type {number} */
    this.nextClientId = 1;
    /** @type {Map<number, string>} tracks leader(s) ever elected per term for election safety */
    this.termLeaders = new Map();
    /** @type {Array<{term: number, leaders: string[], tick: number}>} */
    this.electionConflicts = [];
    /** @type {Array<{index: number, tick: number, a: object, b: object}>} */
    this.commitConflicts = [];
    /** @type {Array<{tick: number, leaders: number, committed: number, maxTerm: number, alive: number}>} */
    this.history = [];

    for (const id of this.nodeIds) {
      this.nodes.set(id, this._createNode(id, 0));
    }
  }

  _createNode(id, tick) {
    return {
      id,
      status: 'up', // 'up' | 'crashed' | 'paused'
      role: 'follower', // 'follower' | 'candidate' | 'leader'
      currentTerm: 0,
      votedFor: null,
      /** @type {Array<{term: number, command: string, clientId: string|null}>} */
      log: [], // 1-indexed logically; log[i-1] is entry at index i
      commitIndex: 0,
      lastApplied: 0,
      leaderId: null,
      votesReceived: new Set(),
      nextIndex: new Map(),
      matchIndex: new Map(),
      electionDeadline: tick + this._randomElectionTimeout(),
      heartbeatDeadline: 0,
      clockSkew: 0,
      pausedQueue: [],
      stats: {
        electionsStarted: 0,
        votesGranted: 0,
        heartbeatsSent: 0,
        appendsAccepted: 0,
        appendsRejected: 0,
        stepDowns: 0,
      },
    };
  }

  _randomElectionTimeout() {
    return this.rng.int(this.config.electionTimeoutMin, this.config.electionTimeoutMax);
  }

  _quorumSize() {
    return Math.floor(this.nodeIds.length / 2) + 1;
  }

  _lastLogIndex(node) {
    return node.log.length;
  }

  _lastLogTerm(node) {
    return node.log.length > 0 ? node.log[node.log.length - 1].term : 0;
  }

  _logTermAt(node, index) {
    if (index <= 0 || index > node.log.length) return 0;
    return node.log[index - 1].term;
  }

  _effectiveTick(node, tick) {
    return tick + node.clockSkew;
  }

  /**
   * Advances the Raft cluster by one discrete tick.
   * @param {number} tick
   * @param {Array<object>} incomingPackets
   */
  step(tick, incomingPackets) {
    for (const pkt of incomingPackets) {
      const target = this.nodes.get(pkt.to);
      if (!target) continue;
      if (target.status === 'crashed') continue;
      if (target.status === 'paused') {
        target.pausedQueue.push(pkt);
        continue;
      }
      this._handlePacket(tick, target, pkt);
    }

    for (const node of this.nodes.values()) {
      if (node.status !== 'up') continue;
      const now = this._effectiveTick(node, tick);
      if (node.role === 'leader') {
        if (now >= node.heartbeatDeadline) {
          this._sendHeartbeats(tick, node);
          node.heartbeatDeadline = now + this.config.heartbeatInterval;
        }
      } else if (now >= node.electionDeadline) {
        this._startElection(tick, node);
      }
    }

    const alive = [...this.nodes.values()].filter((n) => n.status === 'up').length;
    const leaders = [...this.nodes.values()].filter((n) => n.status === 'up' && n.role === 'leader').length;
    const maxTerm = Math.max(0, ...[...this.nodes.values()].map((n) => n.currentTerm));
    const committed = Math.max(0, ...[...this.nodes.values()].map((n) => n.commitIndex));
    this.history.push({ tick, leaders, committed, maxTerm, alive });
    if (this.history.length > 1000) this.history.shift();
  }

  _becomeFollower(tick, node, term, leaderId = null, reason = '') {
    const wasLeader = node.role === 'leader';
    if (term > node.currentTerm) {
      node.currentTerm = term;
      node.votedFor = null;
    }
    node.role = 'follower';
    node.leaderId = leaderId;
    node.votesReceived.clear();
    node.electionDeadline = this._effectiveTick(node, tick) + this._randomElectionTimeout();
    if (wasLeader) {
      node.stats.stepDowns += 1;
      this.eventLog.record({
        tick,
        category: 'node',
        kind: 'step_down',
        node: node.id,
        summary: `${node.id} stepped down to follower in term ${node.currentTerm}${reason ? ` (${reason})` : ''}`,
      });
    }
  }

  _startElection(tick, node) {
    node.currentTerm += 1;
    node.role = 'candidate';
    node.votedFor = node.id;
    node.leaderId = null;
    node.votesReceived = new Set([node.id]);
    node.electionDeadline = this._effectiveTick(node, tick) + this._randomElectionTimeout();
    node.stats.electionsStarted += 1;

    this.eventLog.record({
      tick,
      category: 'node',
      kind: 'election_start',
      node: node.id,
      summary: `${node.id} started election for term ${node.currentTerm}`,
      data: { term: node.currentTerm },
    });

    const lastLogIndex = this._lastLogIndex(node);
    const lastLogTerm = this._lastLogTerm(node);

    for (const peerId of this.nodeIds) {
      if (peerId === node.id) continue;
      this.network.send(tick, {
        from: node.id,
        to: peerId,
        type: 'RequestVote',
        payload: {
          term: node.currentTerm,
          candidateId: node.id,
          lastLogIndex,
          lastLogTerm,
        },
      });
    }

    if (node.votesReceived.size >= this._quorumSize()) {
      this._becomeLeader(tick, node);
    }
  }

  _becomeLeader(tick, node) {
    node.role = 'leader';
    node.leaderId = node.id;
    const nextIdx = this._lastLogIndex(node) + 1;
    for (const peerId of this.nodeIds) {
      if (peerId === node.id) continue;
      node.nextIndex.set(peerId, nextIdx);
      node.matchIndex.set(peerId, 0);
    }

    const prevLeader = this.termLeaders.get(node.currentTerm);
    if (prevLeader && prevLeader !== node.id) {
      this.electionConflicts.push({
        term: node.currentTerm,
        leaders: [prevLeader, node.id],
        tick,
      });
    } else {
      this.termLeaders.set(node.currentTerm, node.id);
    }

    this.eventLog.record({
      tick,
      category: 'node',
      kind: 'leader_elected',
      node: node.id,
      summary: `${node.id} elected LEADER for term ${node.currentTerm} (${node.votesReceived.size}/${this.nodeIds.length} votes)`,
      data: { term: node.currentTerm, votes: [...node.votesReceived] },
    });

    this._sendHeartbeats(tick, node);
    node.heartbeatDeadline = this._effectiveTick(node, tick) + this.config.heartbeatInterval;
  }

  _sendHeartbeats(tick, leader) {
    leader.stats.heartbeatsSent += 1;
    for (const peerId of this.nodeIds) {
      if (peerId === leader.id) continue;
      this._sendAppendEntries(tick, leader, peerId);
    }
  }

  _sendAppendEntries(tick, leader, peerId) {
    const nextIdx = leader.nextIndex.get(peerId) ?? this._lastLogIndex(leader) + 1;
    const prevLogIndex = Math.max(0, nextIdx - 1);
    const prevLogTerm = this._logTermAt(leader, prevLogIndex);
    const entries = leader.log.slice(prevLogIndex);

    this.network.send(tick, {
      from: leader.id,
      to: peerId,
      type: entries.length > 0 ? 'AppendEntries' : 'Heartbeat',
      payload: {
        term: leader.currentTerm,
        leaderId: leader.id,
        prevLogIndex,
        prevLogTerm,
        entries: entries.map((e) => ({ ...e })),
        leaderCommit: leader.commitIndex,
      },
    });
  }

  _handlePacket(tick, node, pkt) {
    const { type, from, payload } = pkt;

    if (type === 'RequestVote') {
      if (payload.term > node.currentTerm) {
        this._becomeFollower(tick, node, payload.term, null, 'higher RequestVote term');
      }
      const lastTerm = this._lastLogTerm(node);
      const lastIdx = this._lastLogIndex(node);
      const logUpToDate =
        payload.lastLogTerm > lastTerm ||
        (payload.lastLogTerm === lastTerm && payload.lastLogIndex >= lastIdx);
      const canVote =
        payload.term >= node.currentTerm &&
        (node.votedFor === null || node.votedFor === payload.candidateId) &&
        logUpToDate;

      if (canVote) {
        node.votedFor = payload.candidateId;
        node.electionDeadline = this._effectiveTick(node, tick) + this._randomElectionTimeout();
        node.stats.votesGranted += 1;
      }

      this.network.send(tick, {
        from: node.id,
        to: from,
        type: 'VoteResponse',
        payload: {
          term: node.currentTerm,
          voteGranted: canVote,
          voterId: node.id,
        },
      });
      return;
    }

    if (type === 'VoteResponse') {
      if (payload.term > node.currentTerm) {
        this._becomeFollower(tick, node, payload.term, null, 'higher VoteResponse term');
        return;
      }
      if (node.role !== 'candidate' || payload.term !== node.currentTerm) return;
      if (payload.voteGranted) {
        node.votesReceived.add(payload.voterId);
        if (node.votesReceived.size >= this._quorumSize()) {
          this._becomeLeader(tick, node);
        }
      }
      return;
    }

    if (type === 'AppendEntries' || type === 'Heartbeat') {
      if (payload.term < node.currentTerm) {
        this.network.send(tick, {
          from: node.id,
          to: from,
          type: 'AppendResponse',
          payload: {
            term: node.currentTerm,
            success: false,
            matchIndex: 0,
            followerId: node.id,
          },
        });
        return;
      }

      if (payload.term > node.currentTerm || node.role !== 'follower') {
        this._becomeFollower(tick, node, payload.term, payload.leaderId, 'valid leader AppendEntries');
      } else {
        node.leaderId = payload.leaderId;
        node.electionDeadline = this._effectiveTick(node, tick) + this._randomElectionTimeout();
      }

      if (payload.prevLogIndex > node.log.length) {
        node.stats.appendsRejected += 1;
        this.network.send(tick, {
          from: node.id,
          to: from,
          type: 'AppendResponse',
          payload: {
            term: node.currentTerm,
            success: false,
            matchIndex: node.log.length,
            followerId: node.id,
          },
        });
        return;
      }

      if (payload.prevLogIndex > 0 && this._logTermAt(node, payload.prevLogIndex) !== payload.prevLogTerm) {
        node.log.length = payload.prevLogIndex - 1;
        node.stats.appendsRejected += 1;
        this.network.send(tick, {
          from: node.id,
          to: from,
          type: 'AppendResponse',
          payload: {
            term: node.currentTerm,
            success: false,
            matchIndex: node.log.length,
            followerId: node.id,
          },
        });
        return;
      }

      let insertIdx = payload.prevLogIndex;
      for (const entry of payload.entries) {
        insertIdx += 1;
        if (node.log.length >= insertIdx) {
          if (node.log[insertIdx - 1].term !== entry.term) {
            node.log.length = insertIdx - 1;
            node.log.push({ ...entry });
          }
        } else {
          node.log.push({ ...entry });
        }
      }

      if (payload.leaderCommit > node.commitIndex) {
        const nextCommit = Math.min(payload.leaderCommit, node.log.length);
        this._advanceCommit(tick, node, nextCommit);
      }

      node.stats.appendsAccepted += 1;
      if (payload.entries.length > 0) {
        this.network.send(tick, {
          from: node.id,
          to: from,
          type: 'AppendResponse',
          payload: {
            term: node.currentTerm,
            success: true,
            matchIndex: payload.prevLogIndex + payload.entries.length,
            followerId: node.id,
          },
        });
      }
      return;
    }

    if (type === 'AppendResponse') {
      if (payload.term > node.currentTerm) {
        this._becomeFollower(tick, node, payload.term, null, 'higher AppendResponse term');
        return;
      }
      if (node.role !== 'leader' || payload.term !== node.currentTerm) return;

      if (payload.success) {
        const currentMatch = node.matchIndex.get(payload.followerId) ?? 0;
        const updatedMatch = Math.max(currentMatch, payload.matchIndex);
        node.matchIndex.set(payload.followerId, updatedMatch);
        node.nextIndex.set(payload.followerId, updatedMatch + 1);
        this._tryAdvanceLeaderCommit(tick, node);
      } else {
        const nextIdx = Math.max(1, Math.min(node.nextIndex.get(payload.followerId) ?? 1, payload.matchIndex + 1));
        node.nextIndex.set(payload.followerId, Math.max(1, nextIdx - 1));
        this._sendAppendEntries(tick, node, payload.followerId);
      }
    }
  }

  _tryAdvanceLeaderCommit(tick, leader) {
    const quorum = this._quorumSize();
    for (let idx = leader.log.length; idx > leader.commitIndex; idx -= 1) {
      if (leader.log[idx - 1].term !== leader.currentTerm) continue;
      let replicated = 1;
      for (const peerId of this.nodeIds) {
        if (peerId === leader.id) continue;
        if ((leader.matchIndex.get(peerId) ?? 0) >= idx) replicated += 1;
      }
      if (replicated >= quorum) {
        this._advanceCommit(tick, leader, idx);
        break;
      }
    }
  }

  _advanceCommit(tick, node, newCommitIndex) {
    for (let idx = node.commitIndex + 1; idx <= newCommitIndex; idx += 1) {
      const entry = node.log[idx - 1];
      if (!entry) continue;
      const existing = this.committedHistory.get(idx);
      if (existing && (existing.term !== entry.term || existing.command !== entry.command)) {
        this.commitConflicts.push({
          index: idx,
          tick,
          a: existing,
          b: { term: entry.term, leaderId: node.id, index: idx, command: entry.command },
        });
      } else if (!existing) {
        this.committedHistory.set(idx, {
          term: entry.term,
          leaderId: node.id,
          index: idx,
          command: entry.command,
        });
      }
      if (entry.clientId) {
        const req = this.clientRequests.find((r) => r.id === entry.clientId);
        if (req && req.status !== 'committed') {
          req.status = 'committed';
          req.committedTick = tick;
          this.eventLog.record({
            tick,
            category: 'client',
            kind: 'commit',
            node: node.id,
            summary: `Client write ${req.id} ("${req.command}") COMMITTED at index ${idx} (term ${entry.term})`,
            data: { requestId: req.id, index: idx, term: entry.term },
          });
        }
      }
    }
    node.commitIndex = newCommitIndex;
    node.lastApplied = newCommitIndex;
  }

  /**
   * Submits a client write to the current active leader (or a specified target node).
   */
  clientWrite(tick, command = `SET x=${this.nextClientId}`, preferredNode = null) {
    let target = preferredNode ? this.nodes.get(preferredNode) : null;
    if (!target || target.status !== 'up' || target.role !== 'leader') {
      const leaders = [...this.nodes.values()].filter((n) => n.status === 'up' && n.role === 'leader');
      if (leaders.length === 0) {
        const id = `req-${this.nextClientId++}`;
        this.clientRequests.push({
          id,
          command,
          submittedTick: tick,
          committedTick: null,
          status: 'no_leader',
          leaderId: null,
          term: 0,
          index: 0,
        });
        this.eventLog.record({
          tick,
          category: 'client',
          kind: 'rejected',
          summary: `Client write ${id} rejected: no leader available`,
        });
        return { accepted: false, reason: 'no_leader', id };
      }
      target = leaders[0];
    }

    const id = `req-${this.nextClientId++}`;
    const entry = { term: target.currentTerm, command, clientId: id };
    target.log.push(entry);
    const index = target.log.length;
    this.clientRequests.push({
      id,
      command,
      submittedTick: tick,
      committedTick: null,
      status: 'pending',
      leaderId: target.id,
      term: target.currentTerm,
      index,
    });

    this.eventLog.record({
      tick,
      category: 'client',
      kind: 'write',
      node: target.id,
      summary: `Client write ${id} ("${command}") appended to ${target.id} at index ${index} (term ${target.currentTerm})`,
      data: { requestId: id, index, term: target.currentTerm },
    });

    this._sendHeartbeats(tick, target);
    return { accepted: true, id, leaderId: target.id, index, term: target.currentTerm };
  }

  /** Node lifecycle fault controls */
  crashNode(tick, nodeId) {
    const node = this.nodes.get(nodeId);
    if (!node || node.status === 'crashed') return;
    node.status = 'crashed';
    node.role = 'follower';
    node.votesReceived.clear();
    node.pausedQueue = [];
    this.eventLog.record({
      tick,
      category: 'node',
      kind: 'crash',
      node: nodeId,
      summary: `${nodeId} CRASHED (durable log preserved: ${node.log.length} entries)`,
    });
  }

  restartNode(tick, nodeId) {
    const node = this.nodes.get(nodeId);
    if (!node) return;
    node.status = 'up';
    node.role = 'follower';
    node.leaderId = null;
    node.votesReceived.clear();
    node.pausedQueue = [];
    node.electionDeadline = this._effectiveTick(node, tick) + this._randomElectionTimeout();
    this.eventLog.record({
      tick,
      category: 'node',
      kind: 'restart',
      node: nodeId,
      summary: `${nodeId} RESTARTED at term ${node.currentTerm} (log len=${node.log.length})`,
    });
  }

  pauseNode(tick, nodeId) {
    const node = this.nodes.get(nodeId);
    if (!node || node.status !== 'up') return;
    node.status = 'paused';
    this.eventLog.record({
      tick,
      category: 'node',
      kind: 'pause',
      node: nodeId,
      summary: `${nodeId} PAUSED (stop-the-world GC freeze)`,
    });
  }

  resumeNode(tick, nodeId) {
    const node = this.nodes.get(nodeId);
    if (!node || node.status !== 'paused') return;
    node.status = 'up';
    const queued = node.pausedQueue.splice(0);
    this.eventLog.record({
      tick,
      category: 'node',
      kind: 'resume',
      node: nodeId,
      summary: `${nodeId} RESUMED after GC pause (draining ${queued.length} queued RPCs)`,
    });
    for (const pkt of queued) {
      if (node.status === 'up') {
        this._handlePacket(tick, node, pkt);
      }
    }
  }

  setClockSkew(tick, nodeId, skew) {
    const node = this.nodes.get(nodeId);
    if (!node) return;
    node.clockSkew = skew;
    this.eventLog.record({
      tick,
      category: 'node',
      kind: 'clock_skew',
      node: nodeId,
      summary: `${nodeId} clock skew set to ${skew >= 0 ? '+' : ''}${skew} ticks`,
    });
  }

  getSnapshot() {
    const nodes = [...this.nodes.values()].map((n) => ({
      id: n.id,
      status: n.status,
      role: n.role,
      currentTerm: n.currentTerm,
      votedFor: n.votedFor,
      leaderId: n.leaderId,
      commitIndex: n.commitIndex,
      lastApplied: n.lastApplied,
      logLength: n.log.length,
      clockSkew: n.clockSkew,
      pausedQueueDepth: n.pausedQueue.length,
      log: n.log.map((e, i) => ({ index: i + 1, ...e })),
      stats: { ...n.stats },
    }));

    const committedCount = this.clientRequests.filter((r) => r.status === 'committed').length;
    const leaders = nodes.filter((n) => n.status === 'up' && n.role === 'leader');

    return {
      protocol: 'raft',
      nodes,
      quorumSize: this._quorumSize(),
      leaderCount: leaders.length,
      currentLeaders: leaders.map((l) => l.id),
      maxTerm: Math.max(0, ...nodes.map((n) => n.currentTerm)),
      committedEntries: this.committedHistory.size,
      clientRequests: this.clientRequests.slice(-40),
      metrics: {
        submittedWrites: this.clientRequests.length,
        committedWrites: committedCount,
        rejectedWrites: this.clientRequests.filter((r) => r.status === 'no_leader').length,
        pendingWrites: this.clientRequests.filter((r) => r.status === 'pending').length,
        electionConflicts: this.electionConflicts.length,
        commitConflicts: this.commitConflicts.length,
      },
      history: this.history.slice(-180),
    };
  }
}
