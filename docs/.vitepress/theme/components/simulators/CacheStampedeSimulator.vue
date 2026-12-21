<script setup lang="ts">
import { ref } from 'vue';

const strategy = ref<'naive' | 'singleflight'>('naive');
const cacheWarm = ref(true);
const dbQueries = ref(0);
const cacheHits = ref(0);
const logs = ref<string[]>(['Hot key "home:feed" is warm in Redis. Click "Chaos: Expire Hot Key + 40 Concurrent Reads".']);

function triggerStampede() {
  cacheWarm.value = false;
  const concurrent = 40;

  if (strategy.value === 'naive') {
    dbQueries.value += concurrent;
    logs.value = [
      `CHAOS (Naive): Hot key expired! All ${concurrent} concurrent requests missed Redis and hammered PostgreSQL simultaneously (${concurrent} DB queries)!`,
      ...logs.value,
    ].slice(0, 10);
  } else {
    dbQueries.value += 1;
    cacheHits.value += concurrent - 1;
    logs.value = [
      `PROTECTED (Single-Flight): 1 leader request queried PostgreSQL; ${concurrent - 1} concurrent callers coalesced onto the same in-flight promise!`,
      ...logs.value,
    ].slice(0, 10);
  }

  setTimeout(() => {
    cacheWarm.value = true;
  }, 600);
}

function normalRead() {
  cacheHits.value += 1;
  logs.value = ['Cache HIT in Redis (0.4ms, 0 DB queries).', ...logs.value].slice(0, 10);
}

function resetSim() {
  cacheWarm.value = true;
  dbQueries.value = 0;
  cacheHits.value = 0;
  logs.value = ['Reset Redis & PostgreSQL counters.'];
}
</script>

<template>
  <div class="sdh-tool">
    <div class="sdh-tool-header">
      <div>
        <h4 class="sdh-tool-title">Cache Stampede vs Single-Flight Sandbox</h4>
        <p class="sdh-tool-sub">Hot key expire hole Naive Cache-Aside vs Single-Flight request coalescing-er parthokko dekhun.</p>
      </div>
      <div class="sdh-btn-row" style="margin: 0;">
        <button type="button" class="sdh-btn" :class="{ active: strategy === 'naive' }" @click="strategy = 'naive'">Naive Cache-Aside</button>
        <button type="button" class="sdh-btn" :class="{ active: strategy === 'singleflight' }" @click="strategy = 'singleflight'">Single-Flight Coalescing</button>
      </div>
    </div>

    <div class="sdh-btn-row">
      <button type="button" class="sdh-btn active" @click="normalRead">Normal Read (HIT)</button>
      <button type="button" class="sdh-btn chaos" @click="triggerStampede">Chaos: Expire Hot Key + 40 Concurrent Reads</button>
      <button type="button" class="sdh-btn" @click="resetSim">Reset</button>
    </div>

    <div class="sdh-grid-3">
      <div class="sdh-stat">
        <div class="sdh-stat-label">Redis Key Status</div>
        <div class="sdh-stat-value">{{ cacheWarm ? 'WARM (HIT)' : 'EXPIRED (MISS)' }}</div>
      </div>
      <div class="sdh-stat">
        <div class="sdh-stat-label">Redis Served</div>
        <div class="sdh-stat-value" style="color: #34d399;">{{ cacheHits }}</div>
      </div>
      <div class="sdh-stat">
        <div class="sdh-stat-label">PostgreSQL Queries Hit</div>
        <div class="sdh-stat-value" :style="{ color: dbQueries > 5 ? '#f87171' : '#60a5fa' }">{{ dbQueries }}</div>
      </div>
    </div>

    <div class="sdh-log">
      <div v-for="(line, i) in logs" :key="i">{{ line }}</div>
    </div>
  </div>
</template>
