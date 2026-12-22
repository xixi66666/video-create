<script setup lang="ts">
import {Handle,Position,type HandleConnectable} from '@vue-flow/core'
import CanvasCard from './CanvasCard.vue'
import type {CanvasItem} from '../../lib/creative-canvas'

defineProps<{item:CanvasItem;selected:boolean;connectable:HandleConnectable}>()
const emit=defineEmits<{(e:'open'):void}>()

function onKeydown(event:KeyboardEvent){
 if(event.key!=='Enter'&&event.key!==' ')return
 if(event.repeat)return
 event.preventDefault()
 event.stopPropagation()
 emit('open')
}
</script>

<template>
 <div :class="['board-card-node',{selected}]" :data-canvas-id="item.id" role="button" tabindex="0" :aria-label="`打开详情：${item.title}`" @keydown="onKeydown">
  <Handle type="target" :position="Position.Left" :connectable="connectable"/>
  <CanvasCard :item="item" :selected="selected"/>
  <Handle type="source" :position="Position.Right" :connectable="connectable"/>
 </div>
</template>

<style scoped>
.board-card-node{position:relative;width:260px;height:196px;border-radius:16px}
.board-card-node.selected::after{content:'';position:absolute;inset:-3px;border:1.5px solid #62e6d1;border-radius:16px;pointer-events:none;box-shadow:0 0 0 4px rgba(98,230,209,.12)}
.board-card-node:focus-visible{outline:2px solid #62e6d1;outline-offset:3px;border-radius:16px;box-shadow:0 0 0 6px rgba(98,230,209,.14)}
</style>
