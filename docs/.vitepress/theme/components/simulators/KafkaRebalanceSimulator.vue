<script setup lang="ts">
import { ref, computed } from 'vue';

const partitions = ref(6);
const consumers = ref(3);
const queuedMsgs = ref(120);

const assignment = computed(() => {
  const cCount = Math.max(0, consumers.value);
  const rows: { consumer: string; owned: string[]; idle: boolean }[] = [];
  for (let c = 0; c < cCount; c += 1) {
    rows.push({ consumer: `Consumer-${c + 1}`, owned: [], idle: false });
  }
  if (cCount > 0) {
    for (let p = 0; p < partitions.value; p += 1) {
      rows[p % cCount].owned.push(`P${p}`);
    }
    for (const r of rows) {
      if (r.owned.length === 0) r.idle = true;
    }
  }
  return rows;
});

const activeConsumers = computed(() => assignment.value.filter((c) => !c.idle).length);
const idleConsumers = computed(() => assignment.value.filter((c) => c.idle).length);

function killConsumer() {
  if (consumers.value > 0) consumers.value -= 1;
}

function addBurstLag() {
  queuedMsgs.value += 500;
}
</script>

<template>
  <div class="sdh-tool">
    <div class="sdh-tool-header">
      <div>
        <h4 class="sdh-tool-title">Kafka Partitions & Consumer Group Rebalance</h4>
        <p class="sdh-tool-sub">Consumer > Partition hole extra consumer idle thake; consumer morle baki der moddhe partition rebalance hoy.</p>
      </div>
      <span class="sdh-badge" :class="idleConsumers > 0 ? 'warn' : 'ok'">
        {{ idleConsumers > 0 ? `${idleConsumers} Idle Consumer(s)!` : 'Balanced' }}
      </span>
    </div>

    <div class="sdh-grid-2">
      <label class="sdh-field">
        <span>Topic Partitions: <strong>{{ partitions }}</strong></span>
        <input v-model.number="partitions" type="range" min="2" max="12" step="1" />
      </label>
      <label class="sdh-field">
        <span>Consumers in Group: <strong>{{ consumers }}</strong></span>
        <input v-model.number="consumers" type="range" min="0" max="10" step="1" />
      </label>
    </div>

    <div class="sdh-btn-row">
      <button type="button" class="sdh-btn active" @click="consumers = Math.min(10, consumers + 1)">+ Scale Up Consumer</button>
      <button type="button" class="sdh-btn chaos" @click="killConsumer">Chaos: Kill 1 Consumer</button>
      <button type="button" class="sdh-btn chaos" @click="addBurstLag">Chaos: +500 Msg Lag Spike</button>
    </div>

    <div class="sdh-grid-3" style="margin-bottom: 12px;">
      <div class="sdh-stat">
        <div class="sdh-stat-label">Active Parallelism</div>
        <div class="sdh-stat-value">{{ activeConsumers }} / {{ partitions }} partitions</div>
      </div>
      <div class="sdh-stat">
        <div class="sdh-stat-label">Idle Consumers</div>
        <div class="sdh-stat-value" :style="{ color: idleConsumers > 0 ? '#fbbf24' : '#34d399' }">{{ idleConsumers }}</div>
      </div>
      <div class="sdh-stat">
        <div class="sdh-stat-label">Consumer Lag</div>
        <div class="sdh-stat-value">{{ queuedMsgs }} msgs</div>
      </div>
    </div>

    <div class="sdh-grid-3">
      <div v-for="row in assignment" :key="row.consumer" class="sdh-stat">
        <div style="display: flex; justify-content: space-between;">
          <strong>{{ row.consumer }}</strong>
          <span class="sdh-badge" :class="row.idle ? 'warn' : 'ok'">{{ row.idle ? 'IDLE' : 'ACTIVE' }}</span>
        </div>
        <div class="sdh-tool-sub" style="margin-top: 6px;">
          Owned: <strong>{{ row.owned.join(', ') || 'None (exceeds partition count)' }}</strong>
        </div>
      </div>
    </div>
  </div>
</template>
