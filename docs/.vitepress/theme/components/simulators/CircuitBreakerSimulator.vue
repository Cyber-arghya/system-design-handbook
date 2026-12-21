<script setup lang="ts">
import { ref } from 'vue';

const state = ref<'CLOSED' | 'OPEN' | 'HALF-OPEN'>('CLOSED');
const dbDown = ref(false);
const failures = ref(0);
const threshold = 4;
const logs = ref<string[]>(['Circuit is CLOSED. Send requests normally, or click "Chaos: Break Downstream DB".']);

function addLog(msg: string) {
  logs.value = [msg, ...logs.value].slice(0, 10);
}

function sendRequest() {
  if (state.value === 'OPEN') {
    addLog('FAST-FAIL (0ms): Circuit is OPEN — returned fallback without calling downstream DB!');
    return;
  }

  if (dbDown.value) {
    failures.value += 1;
    if (state.value === 'HALF-OPEN' || failures.value >= threshold) {
      state.value = 'OPEN';
      addLog(`500 Error (${failures.value}/${threshold}) -> Circuit TRIPPED to OPEN! Protecting DB.`);
    } else {
      addLog(`500 Error from DB (${failures.value}/${threshold} before trip)`);
    }
    return;
  }

  // DB healthy
  if (state.value === 'HALF-OPEN') {
    state.value = 'CLOSED';
    failures.value = 0;
    addLog('200 OK on Half-Open probe -> Circuit RECOVERED to CLOSED!');
  } else {
    failures.value = Math.max(0, failures.value - 1);
    addLog('200 OK from DB (Circuit CLOSED)');
  }
}

function moveToHalfOpen() {
  if (state.value === 'OPEN') {
    state.value = 'HALF-OPEN';
    addLog('Cooldown expired -> Circuit entered HALF-OPEN (next request is a canary probe).');
  }
}

function resetSim() {
  state.value = 'CLOSED';
  dbDown.value = false;
  failures.value = 0;
  logs.value = ['Reset Circuit Breaker to CLOSED.'];
}
</script>

<template>
  <div class="sdh-tool">
    <div class="sdh-tool-header">
      <div>
        <h4 class="sdh-tool-title">Circuit Breaker FSM Simulator (Closed → Open → Half-Open)</h4>
        <p class="sdh-tool-sub">Downstream DB slow/fail hole retry storm na kore Circuit Breaker kivabe fast-fail kore protect kore.</p>
      </div>
      <span
        class="sdh-badge"
        :class="state === 'CLOSED' ? 'ok' : state === 'OPEN' ? 'err' : 'warn'"
      >
        State: {{ state }}
      </span>
    </div>

    <div class="sdh-btn-row">
      <button type="button" class="sdh-btn active" @click="sendRequest">Send Request</button>
      <button type="button" class="sdh-btn chaos" @click="dbDown = !dbDown">
        {{ dbDown ? 'Recover Downstream DB' : 'Chaos: Break Downstream DB' }}
      </button>
      <button v-if="state === 'OPEN'" type="button" class="sdh-btn" @click="moveToHalfOpen">Simulate Cooldown → Half-Open</button>
      <button type="button" class="sdh-btn" @click="resetSim">Reset</button>
    </div>

    <div class="sdh-grid-3">
      <div class="sdh-stat">
        <div class="sdh-stat-label">Breaker State</div>
        <div class="sdh-stat-value">{{ state }}</div>
      </div>
      <div class="sdh-stat">
        <div class="sdh-stat-label">Downstream DB</div>
        <div class="sdh-stat-value" :style="{ color: dbDown ? '#f87171' : '#34d399' }">
          {{ dbDown ? 'FAILING' : 'HEALTHY' }}
        </div>
      </div>
      <div class="sdh-stat">
        <div class="sdh-stat-label">Failure Counter</div>
        <div class="sdh-stat-value">{{ failures }} / {{ threshold }}</div>
      </div>
    </div>

    <div class="sdh-log">
      <div v-for="(line, i) in logs" :key="i">{{ line }}</div>
    </div>
  </div>
</template>
