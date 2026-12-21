<script setup lang="ts">
import { ref } from 'vue';

const btreePages = ref<number[][]>([[10, 20]]);
const memtable = ref<number[]>([]);
const sstables = ref<number[][]>([]);
const bloomSkipped = ref(0);
const diskReads = ref(0);
const diskWrites = ref(0);
const logs = ref<string[]>(['Insert keys or trigger Random Write Flood to compare B+Tree page splits vs LSM Memtable flushes.']);

function addLog(msg: string) {
  logs.value = [msg, ...logs.value].slice(0, 12);
}

function insertKey(val: number) {
  // B+Tree: find page, insert sorted, split if > 4 keys
  let pageIdx = btreePages.value.findIndex((p) => val <= p[p.length - 1]);
  if (pageIdx === -1) pageIdx = btreePages.value.length - 1;
  const page = [...btreePages.value[pageIdx], val].sort((a, b) => a - b);
  diskWrites.value += 1;

  if (page.length > 4) {
    const mid = Math.floor(page.length / 2);
    btreePages.value.splice(pageIdx, 1, page.slice(0, mid), page.slice(mid));
    diskWrites.value += 1;
    addLog(`Key ${val}: B+Tree page split! (Random page rewrite) | LSM: appended to Memtable`);
  } else {
    btreePages.value[pageIdx] = page;
    addLog(`Key ${val}: B+Tree updated in-place | LSM: fast sequential Memtable write`);
  }

  // LSM: append to memtable, flush at 4 items
  memtable.value = [...memtable.value, val].sort((a, b) => a - b);
  if (memtable.value.length >= 4) {
    sstables.value = [memtable.value, ...sstables.value].slice(0, 4);
    memtable.value = [];
    addLog('LSM Memtable full -> flushed immutable SSTable to disk (sequential I/O)');
  }
}

function randomWriteFlood() {
  for (let i = 0; i < 6; i += 1) {
    insertKey(Math.floor(Math.random() * 900) + 10);
  }
}

function lookupMissingKey() {
  const missing = 9999;
  diskReads.value += 1; // B+Tree descends root->leaf
  bloomSkipped.value += sstables.value.length;
  addLog(`Read missing key ${missing}: B+Tree did tree traversal | LSM Bloom Filter skipped ${sstables.value.length} SSTables!`);
}

function resetSim() {
  btreePages.value = [[10, 20]];
  memtable.value = [];
  sstables.value = [];
  bloomSkipped.value = 0;
  diskReads.value = 0;
  diskWrites.value = 0;
  logs.value = ['Reset B+Tree and LSM-Tree engines.'];
}
</script>

<template>
  <div class="sdh-tool">
    <div class="sdh-tool-header">
      <div>
        <h4 class="sdh-tool-title">B+Tree vs LSM-Tree Storage Engine Simulator</h4>
        <p class="sdh-tool-sub">Random write flood-e B+Tree page split kore, ar LSM-Tree Memtable → SSTable sequential flush kore.</p>
      </div>
      <span class="sdh-badge ok">Storage Internals</span>
    </div>

    <div class="sdh-btn-row">
      <button type="button" class="sdh-btn active" @click="insertKey(Math.floor(Math.random() * 90) + 5)">Insert 1 Key</button>
      <button type="button" class="sdh-btn chaos" @click="randomWriteFlood">Chaos: 6x Random Write Flood</button>
      <button type="button" class="sdh-btn" @click="lookupMissingKey">Read Missing Key (Bloom Test)</button>
      <button type="button" class="sdh-btn" @click="resetSim">Reset</button>
    </div>

    <div class="sdh-grid-2">
      <div class="sdh-stat">
        <div class="sdh-stat-label">B+Tree Leaf Pages (In-Place)</div>
        <div style="margin-top: 6px; font-size: 0.85rem;">
          <span v-for="(p, idx) in btreePages" :key="idx" class="sdh-badge" style="margin: 2px;">
            P{{ idx + 1 }}: [{{ p.join(', ') }}]
          </span>
        </div>
        <div class="sdh-tool-sub" style="margin-top: 6px;">Page writes: {{ diskWrites }} · Reads: {{ diskReads }}</div>
      </div>

      <div class="sdh-stat">
        <div class="sdh-stat-label">LSM-Tree (Memtable + SSTables)</div>
        <div style="margin-top: 6px; font-size: 0.85rem;">
          <div><strong>Memtable:</strong> [{{ memtable.join(', ') || 'empty' }}]</div>
          <div style="margin-top: 4px;">
            <strong>SSTables:</strong>
            <span v-for="(s, idx) in sstables" :key="idx" class="sdh-badge ok" style="margin: 2px;">
              L0-{{ idx + 1 }}: [{{ s.join(', ') }}]
            </span>
          </div>
        </div>
        <div class="sdh-tool-sub" style="margin-top: 6px;">SSTable reads skipped by Bloom Filter: {{ bloomSkipped }}</div>
      </div>
    </div>

    <div class="sdh-log">
      <div v-for="(line, i) in logs" :key="i">{{ line }}</div>
    </div>
  </div>
</template>
