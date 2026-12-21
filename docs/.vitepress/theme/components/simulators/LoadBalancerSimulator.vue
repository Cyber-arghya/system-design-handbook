<script setup lang="ts">
import { ref } from 'vue';

interface NodeState {
  id: number;
  name: string;
  alive: boolean;
  latencyMs: number;
  activeConns: number;
  totalHandled: number;
}

const algo = ref<'rr' | 'least' | 'p2c'>('p2c');
const rrIndex = ref(0);
const nodes = ref<NodeState[]>([
  { id: 1, name: 'API-1', alive: true, latencyMs: 25, activeConns: 0, totalHandled: 0 },
  { id: 2, name: 'API-2', alive: true, latencyMs: 25, activeConns: 0, totalHandled: 0 },
  { id: 3, name: 'API-3', alive: true, latencyMs: 25, activeConns: 0, totalHandled: 0 },
  { id: 4, name: 'API-4', alive: true, latencyMs: 25, activeConns: 0, totalHandled: 0 },
]);
const logs = ref<string[]>(['Ready — select an algorithm and send requests or trigger a Chaos preset.']);

function addLog(msg: string) {
  logs.value = [msg, ...logs.value].slice(0, 12);
}

function pickNode(): NodeState | null {
  const healthy = nodes.value.filter((n) => n.alive);
  if (!healthy.length) return null;

  if (algo.value === 'rr') {
    const picked = healthy[rrIndex.value % healthy.length];
    rrIndex.value += 1;
    return picked;
  }
  if (algo.value === 'least') {
    return healthy.reduce((best, cur) => (cur.activeConns < best.activeConns ? cur : best), healthy[0]);
  }
  // Power of Two Choices (P2C)
  if (healthy.length === 1) return healthy[0];
  const i = Math.floor(Math.random() * healthy.length);
  let j = Math.floor(Math.random() * healthy.length);
  if (j === i) j = (i + 1) % healthy.length;
  return healthy[i].activeConns <= healthy[j].activeConns ? healthy[i] : healthy[j];
}

function sendRequests(count: number) {
  for (let k = 0; k < count; k += 1) {
    const target = pickNode();
    if (!target) {
      addLog('503 Service Unavailable — all backend nodes are dead!');
      return;
    }
    target.activeConns += 1;
    target.totalHandled += 1;
    const duration = target.latencyMs;
    setTimeout(() => {
      target.activeConns = Math.max(0, target.activeConns - 1);
    }, duration * 4); // scaled for visual feedback
  }
  addLog(`Dispatched ${count} req(s) via ${algo.value.toUpperCase()}`);
}

function toggleKillNode2() {
  const n2 = nodes.value[1];
  n2.alive = !n2.alive;
  n2.activeConns = 0;
  addLog(n2.alive ? 'Recovered API-2 (health check passed)' : 'CHAOS: Killed API-2 (health check failed -> drained)');
}

function toggleSlowNode2() {
  const n2 = nodes.value[1];
  n2.latencyMs = n2.latencyMs > 100 ? 25 : 500;
  addLog(
    n2.latencyMs > 100
      ? 'CHAOS: Injected 500ms latency on API-2 — watch Least Conn / P2C avoid it!'
      : 'Cleared latency on API-2 (back to 25ms)',
  );
}

function resetSim() {
  rrIndex.value = 0;
  nodes.value.forEach((n) => {
    n.alive = true;
    n.latencyMs = 25;
    n.activeConns = 0;
    n.totalHandled = 0;
  });
  logs.value = ['Reset all 4 nodes to healthy (25ms).'];
}
</script>

<template>
  <div class="sdh-tool">
    <div class="sdh-tool-header">
      <div>
        <h4 class="sdh-tool-title">Load Balancer Simulator (RR vs Least Conn vs P2C)</h4>
        <p class="sdh-tool-sub">Backend slow hole Round Robin queue jam kore, kintu Least Connections & P2C smartly avoid kore.</p>
      </div>
      <div class="sdh-btn-row" style="margin: 0;">
        <button type="button" class="sdh-btn" :class="{ active: algo === 'rr' }" @click="algo = 'rr'">Round Robin</button>
        <button type="button" class="sdh-btn" :class="{ active: algo === 'least' }" @click="algo = 'least'">Least Conn</button>
        <button type="button" class="sdh-btn" :class="{ active: algo === 'p2c' }" @click="algo = 'p2c'">P2C</button>
      </div>
    </div>

    <div class="sdh-btn-row">
      <button type="button" class="sdh-btn active" @click="sendRequests(1)">Send 1 Req</button>
      <button type="button" class="sdh-btn active" @click="sendRequests(20)">Send 20 Burst</button>
      <button type="button" class="sdh-btn chaos" @click="toggleKillNode2">
        {{ nodes[1].alive ? 'Chaos: Kill API-2' : 'Recover API-2' }}
      </button>
      <button type="button" class="sdh-btn chaos" @click="toggleSlowNode2">
        {{ nodes[1].latencyMs > 100 ? 'Clear API-2 Slowness' : 'Chaos: 500ms Latency on API-2' }}
      </button>
      <button type="button" class="sdh-btn" @click="resetSim">Reset</button>
    </div>

    <div class="sdh-grid-4">
      <div v-for="node in nodes" :key="node.id" class="sdh-stat">
        <div style="display: flex; justify-content: space-between; align-items: center;">
          <strong>{{ node.name }}</strong>
          <span class="sdh-badge" :class="!node.alive ? 'err' : node.latencyMs > 100 ? 'warn' : 'ok'">
            {{ !node.alive ? 'DOWN' : `${node.latencyMs}ms` }}
          </span>
        </div>
        <div class="sdh-stat-value">{{ node.activeConns }} active</div>
        <div class="sdh-tool-sub">Total handled: {{ node.totalHandled }}</div>
      </div>
    </div>

    <div class="sdh-log">
      <div v-for="(line, i) in logs" :key="i">{{ line }}</div>
    </div>
  </div>
</template>
