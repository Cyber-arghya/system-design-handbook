<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue';

const isOpen = ref(false);
const svgHtml = ref('');
const scale = ref(1);
const translateX = ref(0);
const translateY = ref(0);
const dragging = ref(false);
let startX = 0;
let startY = 0;

function openWithSvg(svgEl: SVGElement) {
  const clone = svgEl.cloneNode(true) as SVGElement;
  clone.removeAttribute('style');
  clone.style.maxWidth = 'none';
  clone.style.maxHeight = 'none';
  clone.style.width = '100%';
  clone.style.height = 'auto';
  svgHtml.value = clone.outerHTML;
  scale.value = 1;
  translateX.value = 0;
  translateY.value = 0;
  isOpen.value = true;
  document.body.style.overflow = 'hidden';
}

function close() {
  isOpen.value = false;
  svgHtml.value = '';
  document.body.style.overflow = '';
}

function zoom(delta: number) {
  scale.value = Math.min(4, Math.max(0.4, Number((scale.value + delta).toFixed(2))));
}

function resetView() {
  scale.value = 1;
  translateX.value = 0;
  translateY.value = 0;
}

function onWheel(e: WheelEvent) {
  e.preventDefault();
  zoom(e.deltaY < 0 ? 0.15 : -0.15);
}

function onPointerDown(e: PointerEvent) {
  dragging.value = true;
  startX = e.clientX - translateX.value;
  startY = e.clientY - translateY.value;
}

function onPointerMove(e: PointerEvent) {
  if (!dragging.value) return;
  translateX.value = e.clientX - startX;
  translateY.value = e.clientY - startY;
}

function onPointerUp() {
  dragging.value = false;
}

function onDocClick(e: MouseEvent) {
  const target = e.target as HTMLElement | null;
  if (!target) return;
  const container = target.closest('.vp-doc .mermaid');
  if (!container) return;
  const svg = container.querySelector('svg');
  if (svg) openWithSvg(svg);
}

function onKeyDown(e: KeyboardEvent) {
  if (!isOpen.value) return;
  if (e.key === 'Escape') close();
  else if (e.key === '+' || e.key === '=') zoom(0.2);
  else if (e.key === '-') zoom(-0.2);
  else if (e.key === '0') resetView();
}

onMounted(() => {
  document.addEventListener('click', onDocClick);
  document.addEventListener('keydown', onKeyDown);
});

onUnmounted(() => {
  document.removeEventListener('click', onDocClick);
  document.removeEventListener('keydown', onKeyDown);
  document.body.style.overflow = '';
});
</script>

<template>
  <Teleport to="body">
    <div v-if="isOpen" class="sdh-lb-backdrop" @click.self="close">
      <div class="sdh-lb-toolbar">
        <span class="sdh-lb-hint">Drag to pan · Scroll or +/- to zoom · Esc to close</span>
        <div class="sdh-lb-actions">
          <button type="button" class="sdh-lb-btn" @click="zoom(-0.25)">−</button>
          <span class="sdh-lb-zoom">{{ Math.round(scale * 100) }}%</span>
          <button type="button" class="sdh-lb-btn" @click="zoom(0.25)">+</button>
          <button type="button" class="sdh-lb-btn" @click="resetView">Reset</button>
          <button type="button" class="sdh-lb-btn close" @click="close">✕ Close</button>
        </div>
      </div>

      <div
        class="sdh-lb-stage"
        :class="{ dragging }"
        @wheel="onWheel"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointerleave="onPointerUp"
      >
        <div
          class="sdh-lb-canvas"
          :style="{
            transform: `translate(${translateX}px, ${translateY}px) scale(${scale})`,
          }"
          v-html="svgHtml"
        />
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.sdh-lb-backdrop {
  position: fixed;
  inset: 0;
  z-index: 9999;
  background: rgba(10, 12, 18, 0.92);
  backdrop-filter: blur(4px);
  display: flex;
  flex-direction: column;
}

.sdh-lb-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 18px;
  background: rgba(20, 24, 34, 0.95);
  border-bottom: 1px solid rgba(255, 255, 255, 0.12);
}

.sdh-lb-hint {
  font-size: 0.82rem;
  color: #a1a1aa;
}

.sdh-lb-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.sdh-lb-zoom {
  min-width: 48px;
  text-align: center;
  font-size: 0.85rem;
  font-weight: 600;
  color: #e4e4e7;
}

.sdh-lb-btn {
  padding: 5px 12px;
  border-radius: 7px;
  border: 1px solid rgba(255, 255, 255, 0.18);
  background: rgba(255, 255, 255, 0.08);
  color: #f4f4f5;
  font-size: 0.84rem;
  font-weight: 600;
  cursor: pointer;
}

.sdh-lb-btn:hover {
  border-color: #60a5fa;
  color: #60a5fa;
}

.sdh-lb-btn.close {
  border-color: rgba(248, 113, 113, 0.45);
  color: #fca5a5;
}

.sdh-lb-stage {
  flex: 1;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: grab;
  padding: 24px;
  user-select: none;
}

.sdh-lb-stage.dragging {
  cursor: grabbing;
}

.sdh-lb-canvas {
  width: min(92vw, 1400px);
  max-height: 85vh;
  transform-origin: center center;
  transition: transform 0.05s linear;
}
</style>
