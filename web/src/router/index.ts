import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router';
import NotesView from '../views/NotesView.vue';
import PublicStreamView from '../views/PublicStreamView.vue';
import SingleNoteView from '../views/SingleNoteView.vue';
import AssistantView from '../views/AssistantView.vue';
import NotFoundView from '../views/NotFoundView.vue';

const routes: RouteRecordRaw[] = [
  {
    path: '/',
    name: 'notes',
    component: NotesView,
  },
  {
    path: '/public/:userId',
    name: 'public-stream',
    component: PublicStreamView,
  },
  {
    path: '/shared/:thingId',
    name: 'shared-note',
    props: { mode: 'shared' },
    component: SingleNoteView,
  },
  {
    path: '/note/:thingId',
    name: 'private-note',
    props: { mode: 'private' },
    component: SingleNoteView,
  },
  {
    path: '/assistant/authorize',
    name: 'assistant-authorize',
    component: AssistantView,
  },
  {
    path: '/assistant/connections',
    name: 'assistant-connections',
    component: AssistantView,
  },
  {
    path: '/:pathMatch(.*)*',
    name: 'not-found',
    component: NotFoundView,
  },
];

export const router = createRouter({
  history: createWebHistory(),
  routes,
});
