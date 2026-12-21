<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue';

const algo = ref<'token' | 'sliding'>('token');
const capacity = ref(10);
const refillPerSec = ref(2);
const tokens = ref(10);
const windowHits = ref<number[]>([]);
const allowedCount = ref(0);
const blockedCount = ref(0);
const logs = ref<string[]>(['Ready — send single requests or trigger a 20x burst to see 429 throttling.']);

let timer: ReturnType<typeof setInterval> | null = null;

function addLog(msg: string) {
  logs.value = [msg, ...logs.value].slice(0, 12);
}

function sendReq(count: number) {
  const now = Date.now();
  let ok = 0;
  let blocked = 0;

  for (let i = 0; i < count; i += 1) {
    if (algo.value === 'token') {
      if (tokens.value >= 1) {
        tokens.value -= 1;
        ok += 1;
      } else {
        blocked += 1;
      }
    } else {
      windowHits.value = windowHits.value.filter((t) => now - t < 5000);
      if (windowHits.value.length < capacity.value) {
        windowHits.value.push(now);
        ok += 1;
      } else {
        blocked += 1;
      }
    }
  }
  allowedCount.value += ok;
  blockedCount.value += blocked;
  addLog(`Sent ${count}: ${ok} × 200 OK | ${blocked} × 429 Too Many Requests`);
}

function resetSim() {
  tokens.value = capacity.value;
  windowHits.value = [];
  allowedCount.value = 0;
  blockedCount.value = 0;
  logs.value = ['Reset bucket & counters.'];
}

onMounted(() => {
  timer = setInterval(() => {
    const now = Date.now();
    if (algo.value === 'token') {
      tokens.value = Math.min(capacity.value, Number((tokens.value + refillPerSec.value / 4).toFixed(2)));
    } else {
      windowHits.value = windowHits.value.filter((t) => now - t < 5000);
    }
  }, 250);
});

onUnmounted(() => {
  if (timer) clearInterval(timer);
});
</script>

<template>
  <div class="sdh-tool">
    <div class="sdh-tool-header">
      <div>
        <h4 class="sdh-tool-title">Rate Limiter Simulator (Token Bucket vs Sliding Window)</h4>
        <p class="sdh-tool-sub">Burst traffic pathiye dekhun Token Bucket ar Sliding Window kivabe `429` drop kore.</p>
      </div>
      <div class="sdh-btn-row" style="margin: 0;">
        <button type="button" class="sdh-btn" :class="{ active: algo === 'token' }" @click="algo = 'token'">Token Bucket</button>
        <button type="button" class="sdh-btn" :class="{ active: algo === 'sliding' }" @click="algo = 'sliding'">Sliding Window (5s)</button>
      </div>
    </div>

    <div class="sdh-grid-2">
      <label class="sdh-field">
        <span>Bucket / Window Capacity: <strong>{{ capacity }} reqs</strong></span>
        <input v-model.number="capacity" type="range" min="4" max="30" step="2" />
      </label>
      <label class="sdh-field">
        <span>Refill Rate (Token Bucket): <strong>{{ refillPerSec }} / sec</strong></span>
        <input v-model.number="refillPerSec" type="range" min="1" max="10" step="1" :disabled="algo !== 'token'" />
      </label>
    </div>

    <div class="sdh-btn-row">
      <button type="button" class="sdh-btn active" @click="sendReq(1)">Send 1 Req</button>
      <button type="button" class="sdh-btn chaos" @click="sendReq(15)">Chaos: Send 15x Burst</button>
      <button type="button" class="sdh-btn" @click="resetSim">Reset</button>
    </div>

    <div class="sdh-grid-3">
      <div class="sdh-stat">
        <div class="sdh-stat-label">{{ algo === 'token' ? 'Available Tokens' : 'Window Usage (5s)' }}</div>
        <div class="sdh-stat-value">
          {{ algo === 'token' ? `${tokens.toFixed(1)} / ${capacity}` : `${windowHits.length} / ${capacity}` }}
        </div>
      </div>
      <div class="sdh-stat">
        <div class="sdh-stat-label">200 OK Allowed</div>
        <div class="sdh-stat-value" style="color: #34d399;">{{ allowedCount }}</div>
      </div>
      <div class="sdh-stat">
        <div class="sdh-stat-label">429 Rate Limited</div>
        <div class="sdh-stat-value" style="color: #f87171;">{{ blockedCount }}</div>
      </div>
    </div>

    <div class="sdh-log">
      <div v-for="(line, i) in logs" :key="i">{{ line }}</div>
    </div>
  </div>
</template>
