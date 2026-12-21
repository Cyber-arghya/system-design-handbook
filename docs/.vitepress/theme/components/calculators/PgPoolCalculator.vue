<script setup lang="ts">
import { ref, computed } from 'vue';

const dbCores = ref(8);
const diskType = ref<'nvme' | 'ebs' | 'hdd'>('nvme');
const appReplicas = ref(12);
const avgQueryMs = ref(5);

const sizing = computed(() => {
  // Classic PostgreSQL optimal pool formula: (core_count * 2) + effective_spindle_count
  const spindleFactor = diskType.value === 'nvme' ? 4 : diskType.value === 'ebs' ? 2 : 1;
  const optimalDbPool = dbCores.value * 2 + spindleFactor;
  const pgMaxConnections = Math.max(50, optimalDbPool * 2 + 20); // +20 buffer for admin/migrations
  const perPodDirectPool = Math.max(1, Math.floor(optimalDbPool / appReplicas.value));
  const theoreticalMaxRps = Math.floor(optimalDbPool * (1000 / avgQueryMs.value));
  const needsPgBouncer = appReplicas.value * 5 > optimalDbPool;

  return {
    optimalDbPool,
    pgMaxConnections,
    perPodDirectPool,
    theoreticalMaxRps: theoreticalMaxRps.toLocaleString(),
    needsPgBouncer,
  };
});
</script>

<template>
  <div class="sdh-tool">
    <div class="sdh-tool-header">
      <div>
        <h4 class="sdh-tool-title">PostgreSQL Connection Pool Sizer</h4>
        <p class="sdh-tool-sub">DB CPU cores ar app pod count dile optimal pool size ar PgBouncer dorkar kina ber hobe.</p>
      </div>
      <span class="sdh-badge" :class="sizing.needsPgBouncer ? 'warn' : 'ok'">
        {{ sizing.needsPgBouncer ? 'PgBouncer (Transaction Mode) Recommended' : 'Direct App Pool OK' }}
      </span>
    </div>

    <div class="sdh-grid-4">
      <label class="sdh-field">
        <span>DB vCPUs: <strong>{{ dbCores }}</strong></span>
        <input v-model.number="dbCores" type="range" min="2" max="64" step="2" />
      </label>
      <label class="sdh-field">
        <span>Storage Type</span>
        <select v-model="diskType" class="sdh-select">
          <option value="nvme">Local NVMe SSD</option>
          <option value="ebs">Cloud SSD (EBS gp3)</option>
          <option value="hdd">Spinning Disk (HDD)</option>
        </select>
      </label>
      <label class="sdh-field">
        <span>App Replicas (Pods): <strong>{{ appReplicas }}</strong></span>
        <input v-model.number="appReplicas" type="range" min="1" max="100" step="1" />
      </label>
      <label class="sdh-field">
        <span>Avg Query Time: <strong>{{ avgQueryMs }} ms</strong></span>
        <input v-model.number="avgQueryMs" type="range" min="1" max="50" step="1" />
      </label>
    </div>

    <div class="sdh-grid-4" style="margin-top: 14px;">
      <div class="sdh-stat">
        <div class="sdh-stat-label">Optimal Active DB Pool</div>
        <div class="sdh-stat-value">{{ sizing.optimalDbPool }} conns</div>
      </div>
      <div class="sdh-stat">
        <div class="sdh-stat-label">Postgres max_connections</div>
        <div class="sdh-stat-value">{{ sizing.pgMaxConnections }}</div>
      </div>
      <div class="sdh-stat">
        <div class="sdh-stat-label">Direct Pool / Pod (if no PgBouncer)</div>
        <div class="sdh-stat-value">{{ sizing.perPodDirectPool }} conns</div>
      </div>
      <div class="sdh-stat">
        <div class="sdh-stat-label">DB Max Throughput</div>
        <div class="sdh-stat-value">{{ sizing.theoreticalMaxRps }} QPS</div>
      </div>
    </div>
  </div>
</template>
