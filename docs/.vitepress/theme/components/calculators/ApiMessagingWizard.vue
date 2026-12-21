<script setup lang="ts">
import { ref, computed } from 'vue';

const mode = ref<'sync' | 'realtime' | 'async'>('sync');
const caller = ref<'browser' | 'internal'>('browser');
const needsReplay = ref(false);
const biDirectional = ref(false);

const choice = computed(() => {
  if (mode.value === 'sync') {
    if (caller.value === 'internal') {
      return {
        pick: 'gRPC + Protocol Buffers',
        why: 'Internal microservice-to-microservice communication-e Protobuf binary serialization + HTTP/2 multiplexing REST-er cheye 3–5x faster ar strict schema contract dey.',
      };
    }
    return {
      pick: 'REST (HTTP/JSON + OpenAPI) — or GraphQL for complex UI',
      why: 'Public browser/mobile API-te REST universal, HTTP-cacheable, ar CDN-friendly. Multiple nested views ek call-e lagle GraphQL (+ DataLoader) bhabun.',
    };
  }
  if (mode.value === 'realtime') {
    return biDirectional.value
      ? {
          pick: 'WebSockets (+ Redis Pub/Sub)',
          why: 'Chat, collaborative editor, ba multiplayer game-e client-server dui dik thekei low-latency push lagle WebSockets best.',
        }
      : {
          pick: 'Server-Sent Events (SSE)',
          why: 'Live feed, stock ticker, ba AI token streaming-e shudhu server -> client push lagle SSE plain HTTP-r upor auto-reconnect shoho lightweight.',
        };
  }
  return needsReplay.value
    ? {
        pick: 'Apache Kafka (Event Streaming)',
        why: 'Event replay, multiple independent consumer groups, ar audit/analytics pipeline lagle Kafka distributed commit log best.',
      }
    : {
        pick: 'RabbitMQ / AWS SQS (Message Queue)',
        why: 'Background jobs (email, PDF, webhook retry) ar competing worker pool-er jonno per-message ACK + DLQ simple ar reliable.',
      };
});
</script>

<template>
  <div class="sdh-tool">
    <div class="sdh-tool-header">
      <div>
        <h4 class="sdh-tool-title">API & Messaging Picker Wizard</h4>
        <p class="sdh-tool-sub">Communication pattern select kore REST, GraphQL, gRPC, SSE, WebSockets, RabbitMQ ba Kafka choose korun.</p>
      </div>
      <span class="sdh-badge ok">Decision Guide</span>
    </div>

    <div class="sdh-grid-4">
      <label class="sdh-field">
        <span>Interaction Style</span>
        <select v-model="mode" class="sdh-select">
          <option value="sync">Synchronous Request/Response</option>
          <option value="realtime">Real-Time Push</option>
          <option value="async">Async Decoupled / Background</option>
        </select>
      </label>
      <label class="sdh-field">
        <span>Caller Type</span>
        <select v-model="caller" class="sdh-select" :disabled="mode !== 'sync'">
          <option value="browser">Public Web / Mobile</option>
          <option value="internal">Internal Microservices</option>
        </select>
      </label>
      <label class="sdh-field">
        <span>Bi-directional Push?</span>
        <select v-model="biDirectional" class="sdh-select" :disabled="mode !== 'realtime'">
          <option :value="false">No (Server → Client only)</option>
          <option :value="true">Yes (Two-way)</option>
        </select>
      </label>
      <label class="sdh-field">
        <span>Need Event Replay?</span>
        <select v-model="needsReplay" class="sdh-select" :disabled="mode !== 'async'">
          <option :value="false">No (Task Queue + DLQ)</option>
          <option :value="true">Yes (Multi-consumer + Replay)</option>
        </select>
      </label>
    </div>

    <div class="sdh-stat" style="margin-top: 14px;">
      <div class="sdh-stat-label">Recommended Protocol / Broker</div>
      <div class="sdh-stat-value">{{ choice.pick }}</div>
      <p style="margin: 6px 0 0; font-size: 0.9rem;">{{ choice.why }}</p>
    </div>
  </div>
</template>
