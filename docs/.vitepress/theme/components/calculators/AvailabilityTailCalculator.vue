<script setup lang="ts">
import { ref, computed } from 'vue';

const nines = ref(99.95);
const topology = ref<'series' | 'parallel'>('series');
const componentCount = ref(3);
const singleNodeP99Ms = ref(40);
const fanoutK = ref(10);
const arrivalRps = ref(2000);

const MINUTES_PER_YEAR = 525600;

const result = computed(() => {
  const a = nines.value / 100;
  const composite =
    topology.value === 'series'
      ? Math.pow(a, componentCount.value)
      : 1 - Math.pow(1 - a, componentCount.value);

  const compositePct = (composite * 100).toFixed(4);
  const downtimeMinYear = (1 - composite) * MINUTES_PER_YEAR;
  const downtimeStr =
    downtimeMinYear >= 60
      ? `${(downtimeMinYear / 60).toFixed(2)} hrs/yr`
      : downtimeMinYear >= 1
        ? `${downtimeMinYear.toFixed(2)} min/yr`
        : `${(downtimeMinYear * 60).toFixed(2)} sec/yr`;

  // Probability that at least 1 out of K parallel calls hits >= p99
  const slowReqProb = (1 - Math.pow(0.99, fanoutK.value)) * 100;
  // Little's Law: L = lambda * W
  const concurrentInFlight = Math.ceil(arrivalRps.value * (singleNodeP99Ms.value / 1000));

  return {
    compositePct,
    downtimeStr,
    slowReqProb: slowReqProb.toFixed(1),
    concurrentInFlight: concurrentInFlight.toLocaleString(),
  };
});
</script>

<template>
  <div class="sdh-tool">
    <div class="sdh-tool-header">
      <div>
        <h4 class="sdh-tool-title">Availability & Tail-Latency Calculator</h4>
        <p class="sdh-tool-sub">Series vs Parallel composite nines, fan-out tail latency amplification, ar Little's Law concurrency.</p>
      </div>
      <div class="sdh-btn-row" style="margin: 0;">
        <button type="button" class="sdh-btn" :class="{ active: topology === 'series' }" @click="topology = 'series'">
          Series (AND)
        </button>
        <button type="button" class="sdh-btn" :class="{ active: topology === 'parallel' }" @click="topology = 'parallel'">
          Parallel (OR)
        </button>
      </div>
    </div>

    <div class="sdh-grid-3">
      <label class="sdh-field">
        <span>Per-component SLA: <strong>{{ nines }}%</strong></span>
        <select v-model.number="nines" class="sdh-select">
          <option :value="99">99% (Two nines)</option>
          <option :value="99.9">99.9% (Three nines)</option>
          <option :value="99.95">99.95%</option>
          <option :value="99.99">99.99% (Four nines)</option>
          <option :value="99.999">99.999% (Five nines)</option>
        </select>
      </label>
      <label class="sdh-field">
        <span>Components in path: <strong>{{ componentCount }}</strong></span>
        <input v-model.number="componentCount" type="range" min="1" max="10" step="1" />
      </label>
      <label class="sdh-field">
        <span>Parallel fan-out calls (K): <strong>{{ fanoutK }}</strong></span>
        <input v-model.number="fanoutK" type="range" min="1" max="100" step="1" />
      </label>
      <label class="sdh-field">
        <span>Avg latency W (ms): <strong>{{ singleNodeP99Ms }} ms</strong></span>
        <input v-model.number="singleNodeP99Ms" type="range" min="5" max="500" step="5" />
      </label>
      <label class="sdh-field">
        <span>Arrival rate λ (RPS): <strong>{{ arrivalRps }}</strong></span>
        <input v-model.number="arrivalRps" type="range" min="100" max="20000" step="100" />
      </label>
    </div>

    <div class="sdh-grid-4" style="margin-top: 14px;">
      <div class="sdh-stat">
        <div class="sdh-stat-label">Composite Availability</div>
        <div class="sdh-stat-value">{{ result.compositePct }}%</div>
      </div>
      <div class="sdh-stat">
        <div class="sdh-stat-label">Allowed Downtime</div>
        <div class="sdh-stat-value">{{ result.downtimeStr }}</div>
      </div>
      <div class="sdh-stat">
        <div class="sdh-stat-label">P(≥1 slow call in {{ fanoutK }} fan-out)</div>
        <div class="sdh-stat-value">{{ result.slowReqProb }}%</div>
      </div>
      <div class="sdh-stat">
        <div class="sdh-stat-label">Little's Law In-Flight (L=λW)</div>
        <div class="sdh-stat-value">{{ result.concurrentInFlight }} reqs</div>
      </div>
    </div>
  </div>
</template>
