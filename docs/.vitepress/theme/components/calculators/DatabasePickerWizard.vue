<script setup lang="ts">
import { ref, computed } from 'vue';

const workload = ref<'oltp' | 'olap' | 'search' | 'timeseries' | 'blob' | 'vector'>('oltp');
const consistency = ref<'acid' | 'eventual'>('acid');
const writeScale = ref<'normal' | 'massive'>('normal');
const schemaFlexibility = ref<'strict' | 'flexible'>('strict');

const recommendation = computed(() => {
  if (workload.value === 'blob') {
    return {
      primary: 'Object Storage (S3 / Cloudflare R2)',
      alt: 'CDN + Presigned URLs',
      why: 'Binary files (images, videos, backups) database-e rakhle storage 10x expensive hoy ar backup slow hoy. S3/R2 11 nines durability ar zero-egress (R2) dey.',
    };
  }
  if (workload.value === 'search') {
    return {
      primary: 'Elasticsearch / OpenSearch',
      alt: 'PostgreSQL FTS (small scale)',
      why: 'Inverted index, fuzzy matching, BM25 relevance scoring, ar faceted filtering-er jonno Elasticsearch best. CDC diye primary DB theke sync rakhun.',
    };
  }
  if (workload.value === 'olap') {
    return {
      primary: 'ClickHouse / BigQuery / Snowflake',
      alt: 'Apache Iceberg + DuckDB',
      why: 'Billions of rows-er upor `GROUP BY` ar aggregations columnar engine-e 100x fast chole.',
    };
  }
  if (workload.value === 'timeseries') {
    return {
      primary: 'TimescaleDB (Postgres) or Prometheus/InfluxDB',
      alt: 'ClickHouse for high-cardinality events',
      why: 'Time-partitioned chunks + Gorilla/delta compression diye metrics & IoT data efficiently store hoy.',
    };
  }
  if (workload.value === 'vector') {
    return {
      primary: 'pgvector (Postgres) or Qdrant / Pinecone',
      alt: 'Hybrid BM25 + HNSW in Elasticsearch',
      why: '10M vectors-er niche hole `pgvector` diye relational + vector ek DB-te rakha shohoj; 100M+ scale-e dedicated Qdrant/Pinecone.',
    };
  }

  // OLTP branch
  if (consistency.value === 'acid' && writeScale.value === 'normal') {
    return {
      primary: 'PostgreSQL 16 (Primary + Read Replicas)',
      alt: 'MySQL 8 / CockroachDB (multi-region)',
      why: 'ACID transactions, joins, JSONB, GIN/GiST indexes — 95% OLTP app-er jonno default best choice.',
    };
  }
  if (consistency.value === 'acid' && writeScale.value === 'massive') {
    return {
      primary: 'CockroachDB / TiDB / Citus (Sharded Postgres)',
      alt: 'DynamoDB Transactions',
      why: 'Single primary write limit cross korle Distributed SQL (Raft-backed shards) ACID rekhei horizontal write scaling dey.',
    };
  }
  if (schemaFlexibility.value === 'flexible' && writeScale.value === 'normal') {
    return {
      primary: 'MongoDB',
      alt: 'PostgreSQL JSONB',
      why: 'Nested document model ar rapid schema evolution-er jonno MongoDB clean.',
    };
  }
  if (writeScale.value === 'massive') {
    return {
      primary: 'DynamoDB or Apache Cassandra / ScyllaDB',
      alt: 'Redis Cluster (if ephemeral/in-memory)',
      why: 'Massive write throughput + predictable single-digit ms latency-te DynamoDB (managed KV) ba Cassandra (wide-column) best.',
    };
  }
  return {
    primary: 'PostgreSQL 16 + Redis Cache',
    alt: 'DynamoDB',
    why: 'Balanced OLTP workload-e Postgres + Redis cache-aside shobcheye simple ar maintainable.',
  };
});
</script>

<template>
  <div class="sdh-tool">
    <div class="sdh-tool-header">
      <div>
        <h4 class="sdh-tool-title">Database Picker Wizard</h4>
        <p class="sdh-tool-sub">Workload characteristic select korun — shothik data store recommendation dekhun.</p>
      </div>
      <span class="sdh-badge ok">Recommended</span>
    </div>

    <div class="sdh-grid-4">
      <label class="sdh-field">
        <span>Workload Type</span>
        <select v-model="workload" class="sdh-select">
          <option value="oltp">OLTP (App CRUD / Transactions)</option>
          <option value="olap">OLAP (Analytics / BI)</option>
          <option value="search">Full-Text Search</option>
          <option value="timeseries">Time-Series / Metrics</option>
          <option value="vector">Vector / AI Embeddings</option>
          <option value="blob">Files / Media / Backups</option>
        </select>
      </label>
      <label class="sdh-field">
        <span>Consistency Need</span>
        <select v-model="consistency" class="sdh-select" :disabled="workload !== 'oltp'">
          <option value="acid">Strong ACID (Payments/Orders)</option>
          <option value="eventual">Eventual / Tunable OK</option>
        </select>
      </label>
      <label class="sdh-field">
        <span>Write Scale</span>
        <select v-model="writeScale" class="sdh-select" :disabled="workload !== 'oltp'">
          <option value="normal">&lt; 30k Write QPS</option>
          <option value="massive">&gt; 50k–1M Write QPS</option>
        </select>
      </label>
      <label class="sdh-field">
        <span>Schema Style</span>
        <select v-model="schemaFlexibility" class="sdh-select" :disabled="workload !== 'oltp'">
          <option value="strict">Relational / Fixed</option>
          <option value="flexible">Nested / Dynamic JSON</option>
        </select>
      </label>
    </div>

    <div class="sdh-stat" style="margin-top: 14px;">
      <div class="sdh-stat-label">Best Fit</div>
      <div class="sdh-stat-value">{{ recommendation.primary }}</div>
      <p style="margin: 6px 0 4px; font-size: 0.9rem;">{{ recommendation.why }}</p>
      <div class="sdh-tool-sub"><strong>Alternative:</strong> {{ recommendation.alt }}</div>
    </div>
  </div>
</template>
