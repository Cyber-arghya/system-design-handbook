<script setup lang="ts">
import { ref, computed } from 'vue';

interface Scenario {
  id: number;
  title: string;
  symptom: string;
  options: string[];
  correctIndex: number;
  explanation: string;
  learnMore: { label: string; link: string };
}

const scenarios: Scenario[] = [
  {
    id: 1,
    title: 'Flash Sale-e App Pods Healthy, Kintu Sob Request 500 Timeout',
    symptom:
      'Apni 20-ta Kubernetes app pod scale out korlen (CPU 15%). Kintu checkout API 500 error dicche: "FATAL: remaining connection slots are reserved for superuser".',
    options: [
      'App pod-er RAM aro barano lagbe',
      'Postgres max_connections exhaust hoye gese — PgBouncer (transaction mode) lagbe',
      'CDN cache TTL komiye dite hobe',
      'DNS TTL 300s theke 60s korte hobe',
    ],
    correctIndex: 1,
    explanation:
      'Stateless app pod 20x barale protiti pod jodi 30-ta DB connection khole, tahole 600 connection lage—Postgres-er default 100–200 limit venge jay. PgBouncer transaction pooling diye 600 app connection-ke 40–60 DB connection-e multiplex korte hoy.',
    learnMore: { label: 'Track 04 · Connection Pooling', link: '/track-04-relational-databases/07-connection-management-pooling' },
  },
  {
    id: 2,
    title: 'Midnight-e 12:00 AM Sharp Sob API Latency 100ms → 8s',
    symptom:
      'Protidin thik raat 12:00 AM-e homepage API 10 second dhore hang hoye thake, Postgres CPU 100%, tarpor 12:02 AM-e abar normal hoye jay.',
    options: [
      'Cache Avalanche / Stampede — eksathe sob key expire hoye DB-te thundering herd porche',
      'TCP Slow Start reset hocche',
      'DNS authoritative server down hocche',
      'HTTP/1.1 keep-alive bondho hoye gese',
    ],
    correctIndex: 0,
    explanation:
      'Batch job ba fixed TTL (e.g. 24h) ekshathe midnight-e expire korle hajar hajar request ekshathe cache miss hoye DB-te hit kore. Fix: TTL Jitter + Single-Flight (request coalescing).',
    learnMore: { label: 'Track 07 · Cache Stampede', link: '/track-07-caching/05-distributed-caching-failure-modes' },
  },
  {
    id: 3,
    title: 'DB Slow Hole Traffic 2x Na Hoyeo 10x Bere Gelo',
    symptom:
      'Payment DB 400ms → 2.5s slow howay upstream service-er traffic hothat 1,000 RPS theke 4,500 RPS-e uthe gelo ebong puro system crash korlo.',
    options: [
      'BGP route hijack hoyeche',
      'Retry Storm — aggressive retry without backoff/jitter + no circuit breaker',
      'Redis AOF fsync block korche',
      'Kafka consumer group rebalance hocche',
    ],
    correctIndex: 1,
    explanation:
      'Client timeout 1s ar 3x immediate retry thakle slow DB-te protiti failed request 4x load toiri kore (metastable failure). Fix: Exponential Backoff + Full Jitter + Retry Budget + Circuit Breaker.',
    learnMore: { label: 'Track 14 · Resilience Patterns', link: '/track-14-reliability-sre/02-resilience-patterns' },
  },
  {
    id: 4,
    title: '50M-Follower Celebrity Post Korar Por Feed 15 Minute Delay',
    symptom:
      'Normal user post korle 200ms-e follower-der feed-e ashe. Kintu ekjon football star post korlei Redis queue 50 million job-e jam hoye jay.',
    options: [
      'S3 bucket rate limit hit korche',
      'Pure Fan-out on Write (Push) bottleneck — celebrity-r jonno Hybrid Fan-out dorkar',
      'PostgreSQL B-tree index corrupt hoyeche',
      'TLS handshake fail korche',
    ],
    correctIndex: 1,
    explanation:
      '50M follower-er timeline-e push korte gele 50M Redis write lage. Fix: Hybrid Fan-out — normal user-er jonno push, celebrity-der jonno pull (read time-e merge).',
    learnMore: { label: 'Track 15 · News Feed Case Study', link: '/track-15-case-studies/02-news-feed' },
  },
  {
    id: 5,
    title: 'User Profile Edit Korlo, Refresh Dile Purono Naam Dekhay',
    symptom:
      'User nijer profile update korlo (`200 OK`), kintu 1 second por page reload korlei purono naam dekhay; 5 second por thik hoye jay.',
    options: [
      'Read-your-writes consistency broken — write Primary-te gese, read lagging Replica-te gese',
      'Browser WebSocket disconnect hoyeche',
      'JWT signature invalid hoyeche',
      'Consistent hashing ring tilt hoyeche',
    ],
    correctIndex: 0,
    explanation:
      'Asynchronous replication lag thakle user-er nijer write-er porপরই read replica theke porle stale data ashe. Fix: user-er recent write-er jonno 5–10s primary-te pin kora (read-your-writes session token).',
    learnMore: { label: 'Track 05 · Replication', link: '/track-05-database-internals-scaling/02-replication' },
  },
  {
    id: 6,
    title: 'Payment API Timeout Hole User Double-Charge Hocche',
    symptom:
      'Mobile network weak thakay client retry kore, ar user-er card theke 2 bar taka kete ney.',
    options: [
      'CORS preflight fail korche',
      'Idempotency-Key missing — POST /payments duplicate request detect korche na',
      'TLS 1.2 session ticket expire hoyeche',
      'Nginx keepalive_timeout beshi chhoto',
    ],
    correctIndex: 1,
    explanation:
      'Network retry unavoidable. POST request-e client-generated `Idempotency-Key` + DB unique constraint + stored response replay na thakle duplicate charge hoy.',
    learnMore: { label: 'Track 03 · Idempotency & Retries', link: '/track-03-api-design/05-idempotency-timeouts-retries' },
  },
  {
    id: 7,
    title: 'Consistent Hashing Ring-e 1-ta Node Add Koray 45% Keys Move Hoyeche',
    symptom:
      '4-node cache cluster-e 5th node add korlen, kintu expectation chilo ~20% key move hobe—reality-te 45% cache miss spike korlo.',
    options: [
      'Virtual nodes (vnodes) khub kom (e.g. 1 per physical node) — ring-e skew toiri hoyeche',
      'Redis RDB snapshot off kora chilo',
      'gRPC HTTP/2 connection reuse hocche',
      'Bloom filter false positive 100% hoyeche',
    ],
    correctIndex: 0,
    explanation:
      'Kom virtual node thakle hash ring-e node gulo uneven arc pay, tai ekta node add/remove korle huge key range shift hoy. Fix: protiti physical node-er jonno 100–200 virtual nodes use korun.',
    learnMore: { label: 'Track 09 · Consistent Hashing', link: '/track-09-distributed-systems/10-consistent-hashing' },
  },
  {
    id: 8,
    title: 'Kafka Consumer Group-e 12-ta Pod Dilam, Kintu 6-ta Idle Bose Ache',
    symptom:
      'Order topic-e lag barche, tai apni consumer pod 6 theke 12 korlen—kintu CPU dekhen 6-ta pod 0% idle!',
    options: [
      'Topic-e matro 6-ta Partition ache — 1 partition ek shomoy 1-ta consumer-i porte pare',
      'Kafka KRaft quorum lose hoyeche',
      'ZooKeeper session timeout 1s',
      'Protobuf schema backward compatible na',
    ],
    correctIndex: 0,
    explanation:
      'Kafka consumer group-e parallelism partition count diye bounded. Consumer > Partition hole extra consumer gulo idle thake.',
    learnMore: { label: 'Track 08 · Apache Kafka Deep Dive', link: '/track-08-async-messaging-streaming/03-kafka-deep-dive' },
  },
];

const index = ref(0);
const picked = ref<number | null>(null);
const score = ref(0);
const answered = ref<Set<number>>(new Set());

const current = computed(() => scenarios[index.value]);

function selectOption(optIdx: number) {
  if (picked.value !== null) return;
  picked.value = optIdx;
  if (!answered.value.has(current.value.id) && optIdx === current.value.correctIndex) {
    score.value += 1;
  }
  answered.value.add(current.value.id);
}

function nextScenario() {
  picked.value = null;
  index.value = (index.value + 1) % scenarios.length;
}

function resetGame() {
  index.value = 0;
  picked.value = null;
  score.value = 0;
  answered.value = new Set();
}
</script>

<template>
  <div class="sdh-tool">
    <div class="sdh-tool-header">
      <div>
        <h3 class="sdh-tool-title">"What Breaks First?" Outage Mini-Game</h3>
        <p class="sdh-tool-sub">Scenario {{ index + 1 }} of {{ scenarios.length }} — real production incident diagnose korun.</p>
      </div>
      <span class="sdh-badge ok">Score: {{ score }} / {{ scenarios.length }}</span>
    </div>

    <div class="sdh-stat" style="margin-bottom: 14px;">
      <div class="sdh-stat-label">Incident #{{ current.id }}</div>
      <div style="font-size: 1.05rem; font-weight: 700; margin: 4px 0 8px;">{{ current.title }}</div>
      <p style="margin: 0; font-size: 0.92rem; color: var(--vp-c-text-2);">{{ current.symptom }}</p>
    </div>

    <div class="sdh-quiz-opts">
      <button
        v-for="(opt, idx) in current.options"
        :key="idx"
        type="button"
        class="sdh-quiz-opt"
        :class="{
          correct: picked !== null && idx === current.correctIndex,
          wrong: picked === idx && idx !== current.correctIndex,
        }"
        @click="selectOption(idx)"
      >
        {{ String.fromCharCode(65 + idx) }}. {{ opt }}
      </button>
    </div>

    <div v-if="picked !== null" class="sdh-stat" style="margin-top: 14px;">
      <span class="sdh-badge" :class="picked === current.correctIndex ? 'ok' : 'err'">
        {{ picked === current.correctIndex ? '✔ Correct Diagnosis!' : '✖ Not quite — Root Cause:' }}
      </span>
      <p style="margin: 8px 0;">{{ current.explanation }}</p>
      <a :href="current.learnMore.link" style="font-size: 0.86rem; font-weight: 600;">
        Read deep dive: {{ current.learnMore.label }} →
      </a>
    </div>

    <div class="sdh-btn-row" style="justify-content: space-between; margin-top: 14px;">
      <button type="button" class="sdh-btn" @click="resetGame">Restart Quiz</button>
      <button type="button" class="sdh-btn active" @click="nextScenario">
        {{ index + 1 === scenarios.length ? 'Back to Scenario 1 →' : 'Next Incident →' }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.sdh-quiz-opts {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.sdh-quiz-opt {
  text-align: left;
  padding: 10px 14px;
  border-radius: 8px;
  border: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  font-size: 0.9rem;
  cursor: pointer;
  transition: all 0.15s ease;
}

.sdh-quiz-opt:hover {
  border-color: var(--vp-c-brand-1);
}

.sdh-quiz-opt.correct {
  border-color: #34d399;
  background: rgba(52, 211, 153, 0.12);
}

.sdh-quiz-opt.wrong {
  border-color: #f87171;
  background: rgba(248, 113, 113, 0.12);
}
</style>
