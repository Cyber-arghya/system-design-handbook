<script setup lang="ts">
import { ref } from 'vue';

const primaryVal = ref(1);
const replica1Val = ref(1);
const replica2Val = ref(1);
const primaryAlive = ref(true);
const lagMs = ref(800);
const readYourWrites = ref(false);
const logs = ref<string[]>(['Primary & Replicas synced at v1. Increase lag or kill primary to observe stale reads & failover.']);

function addLog(msg: string) {
  logs.value = [msg, ...logs.value].slice(0, 12);
}

function writeNewValue() {
  if (!primaryAlive.value) {
    addLog('WRITE FAILED: Primary is DOWN! Promote a replica first.');
    return;
  }
  primaryVal.value += 1;
  const targetVersion = primaryVal.value;
  addLog(`Write v${targetVersion} committed on Primary (WAL synced). Replicating asynchronously (${lagMs.value}ms lag)...`);

  setTimeout(() => {
    replica1Val.value = Math.max(replica1Val.value, targetVersion);
    replica2Val.value = Math.max(replica2Val.value, targetVersion);
    addLog(`Replicas caught up to v${targetVersion}.`);
  }, lagMs.value);
}

function readData() {
  if (readYourWrites.value && primaryAlive.value) {
    addLog(`Read (Pinned to Primary): got v${primaryVal.value} (fresh!)`);
    return;
  }
  addLog(`Read (From Replica 1): got v${replica1Val.value} ${replica1Val.value < primaryVal.value ? '⚠️ STALE READ!' : '✔ fresh'}`);
}

function killPrimary() {
  primaryAlive.value = false;
  addLog('CHAOS: Primary crashed! Data not yet replicated is at risk (RPO > 0). Click Promote Replica to recover.');
}

function promoteReplica() {
  primaryAlive.value = true;
  primaryVal.value = replica1Val.value;
  addLog(`Promoted Replica 1 as new Primary at v${primaryVal.value}.`);
}
</script>

<template>
  <div class="sdh-tool">
    <div class="sdh-tool-header">
      <div>
        <h4 class="sdh-tool-title">Replication Lag & Failover Simulator</h4>
        <p class="sdh-tool-sub">Async replication lag-e stale read ar Primary crash-e failover kivabe hoy ta dekhun.</p>
      </div>
      <label style="font-size: 0.84rem; display: flex; align-items: center; gap: 6px; cursor: pointer;">
        <input v-model="readYourWrites" type="checkbox" />
        <strong>Pin Read-Your-Writes to Primary</strong>
      </label>
    </div>

    <label class="sdh-field" style="max-width: 340px;">
      <span>Async Replication Lag: <strong>{{ lagMs }} ms</strong></span>
      <input v-model.number="lagMs" type="range" min="100" max="5000" step="100" />
    </label>

    <div class="sdh-btn-row">
      <button type="button" class="sdh-btn active" @click="writeNewValue">Write Next Version</button>
      <button type="button" class="sdh-btn" @click="readData">Read Data</button>
      <button v-if="primaryAlive" type="button" class="sdh-btn chaos" @click="killPrimary">Chaos: Kill Primary</button>
      <button v-else type="button" class="sdh-btn active" @click="promoteReplica">Promote Replica 1 → Primary</button>
    </div>

    <div class="sdh-grid-3">
      <div class="sdh-stat">
        <div class="sdh-stat-label">Primary DB</div>
        <div class="sdh-stat-value">{{ primaryAlive ? `v${primaryVal}` : 'DEAD' }}</div>
      </div>
      <div class="sdh-stat">
        <div class="sdh-stat-label">Read Replica 1</div>
        <div class="sdh-stat-value">v{{ replica1Val }}</div>
      </div>
      <div class="sdh-stat">
        <div class="sdh-stat-label">Read Replica 2</div>
        <div class="sdh-stat-value">v{{ replica2Val }}</div>
      </div>
    </div>

    <div class="sdh-log">
      <div v-for="(line, i) in logs" :key="i">{{ line }}</div>
    </div>
  </div>
</template>
