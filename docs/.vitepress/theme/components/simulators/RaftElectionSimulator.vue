<script setup lang="ts">
import { ref, computed } from 'vue';

interface RaftNode {
  id: number;
  role: 'Leader' | 'Follower' | 'Candidate' | 'Dead';
  partitioned: boolean;
}

const term = ref(1);
const nodes = ref<RaftNode[]>([
  { id: 1, role: 'Leader', partitioned: false },
  { id: 2, role: 'Follower', partitioned: false },
  { id: 3, role: 'Follower', partitioned: false },
  { id: 4, role: 'Follower', partitioned: false },
  { id: 5, role: 'Follower', partitioned: false },
]);
const logs = ref<string[]>(['Term 1: Node-1 is Leader (5/5 nodes reachable). Majority quorum = 3.']);

const reachableCount = computed(() => nodes.value.filter((n) => n.role !== 'Dead' && !n.partitioned).length);
const hasQuorum = computed(() => reachableCount.value >= 3);

function addLog(msg: string) {
  logs.value = [msg, ...logs.value].slice(0, 10);
}

function electNewLeader() {
  if (!hasQuorum.value) {
    addLog(`ELECTION STALLED: Only ${reachableCount.value}/5 nodes reachable — cannot reach majority quorum (3)!`);
    return;
  }
  term.value += 1;
  const eligible = nodes.value.filter((n) => n.role !== 'Dead' && !n.partitioned);
  const newLeader = eligible[Math.floor(Math.random() * eligible.length)];
  nodes.value.forEach((n) => {
    if (n.role !== 'Dead') n.role = n.id === newLeader.id ? 'Leader' : 'Follower';
  });
  addLog(`Term ${term.value}: Node-${newLeader.id} won election with ${reachableCount.value}/5 votes!`);
}

function killLeader() {
  const leader = nodes.value.find((n) => n.role === 'Leader');
  if (!leader) return;
  leader.role = 'Dead';
  addLog(`CHAOS: Leader Node-${leader.id} killed! Followers timing out -> starting Term ${term.value + 1} election...`);
  setTimeout(electNewLeader, 450);
}

function togglePartition() {
  const currentlyPart = nodes.value.some((n) => n.partitioned);
  if (currentlyPart) {
    nodes.value.forEach((n) => (n.partitioned = false));
    addLog('Network healed! All live nodes rejoined cluster.');
  } else {
    // Isolate Node 1, 2, 3 (minority if 1 dead, or split 2 vs 3)
    nodes.value[0].partitioned = true;
    nodes.value[1].partitioned = true;
    addLog('CHAOS: Network Partition (Nodes 1–2 isolated from Nodes 3–5). Minority side cannot commit!');
    electNewLeader();
  }
}

function resetCluster() {
  term.value = 1;
  nodes.value = [
    { id: 1, role: 'Leader', partitioned: false },
    { id: 2, role: 'Follower', partitioned: false },
    { id: 3, role: 'Follower', partitioned: false },
    { id: 4, role: 'Follower', partitioned: false },
    { id: 5, role: 'Follower', partitioned: false },
  ];
  logs.value = ['Reset 5-node Raft cluster to Term 1.'];
}
</script>

<template>
  <div class="sdh-tool">
    <div class="sdh-tool-header">
      <div>
        <h4 class="sdh-tool-title">Raft Leader Election & Quorum Simulator</h4>
        <p class="sdh-tool-sub">5-node cluster-e Leader kill ba Network Partition kore dekhun majority quorum (3/5) kivabe kaaj kore.</p>
      </div>
      <span class="sdh-badge" :class="hasQuorum ? 'ok' : 'err'">
        Term {{ term }} · {{ hasQuorum ? `Quorum OK (${reachableCount}/5)` : `NO QUORUM (${reachableCount}/5)` }}
      </span>
    </div>

    <div class="sdh-btn-row">
      <button type="button" class="sdh-btn chaos" @click="killLeader">Chaos: Kill Leader</button>
      <button type="button" class="sdh-btn chaos" @click="togglePartition">Chaos: Toggle Network Partition (2 vs 3)</button>
      <button type="button" class="sdh-btn" @click="resetCluster">Reset Cluster</button>
    </div>

    <div class="sdh-grid-4" style="grid-template-columns: repeat(auto-fit, minmax(115px, 1fr));">
      <div v-for="n in nodes" :key="n.id" class="sdh-stat">
        <strong>Node-{{ n.id }}</strong>
        <div style="margin-top: 6px;">
          <span
            class="sdh-badge"
            :class="n.role === 'Dead' ? 'err' : n.role === 'Leader' ? 'ok' : n.partitioned ? 'warn' : ''"
          >
            {{ n.role }}
          </span>
        </div>
        <div v-if="n.partitioned" class="sdh-tool-sub" style="margin-top: 4px;">Partitioned</div>
      </div>
    </div>

    <div class="sdh-log">
      <div v-for="(line, i) in logs" :key="i">{{ line }}</div>
    </div>
  </div>
</template>
