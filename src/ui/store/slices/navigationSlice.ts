/** Navigation slice: which top-level tab is showing. Part of the useByoeStore slice split (see ../useByoeStore.ts). */
import type { StateCreator } from 'zustand';
import type { ByoeStoreState } from '../types.js';

export type NavigationSlice = Pick<ByoeStoreState, 'activeTab' | 'setActiveTab'>;

export const createNavigationSlice: StateCreator<ByoeStoreState, [], [], NavigationSlice> = (set) => ({
  activeTab: 'dashboard',

  setActiveTab: (tab) => set({ activeTab: tab }),
});
