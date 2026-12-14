import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router';
import NotesView from '../views/NotesView.vue';

const routes: RouteRecordRaw[] = [
  {
    path: '/',
    name: 'notes',
    component: NotesView,
  },
  {
    path: '/public/:userId',
    name: 'public-stream',
    component: () => import('../views/PublicStreamView.vue'),
  },
  {
    path: '/shared/:thingId',
    name: 'shared-note',
    props: { mode: 'shared' },
    component: () => import('../views/SingleNoteView.vue'),
  },
  {
    path: '/note/:thingId',
    name: 'private-note',
    props: { mode: 'private' },
    component: () => import('../views/SingleNoteView.vue'),
  },
  {
    path: '/assistant/authorize',
    name: 'assistant-authorize',
    component: () => import('../views/AssistantView.vue'),
  },
  {
    path: '/assistant/connections',
    name: 'assistant-connections',
    component: () => import('../views/AssistantView.vue'),
  },
  {
    path: '/:pathMatch(.*)*',
    name: 'not-found',
    component: () => import('../views/NotFoundView.vue'),
  },
];

export const router = createRouter({
  history: createWebHistory(),
  routes,
});
