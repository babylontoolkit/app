import { atom } from 'nanostores';

/**
 * Whether the credits and plans panel in the header is open. It is a store so other screens, such as
 * Settings › Game Servers, can lead there: that panel is the only place in the app that lists the plans.
 */
export const creditsPanelOpenStore = atom(false);
