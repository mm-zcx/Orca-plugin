// The slice of `window.orca` the panel adapters use, so components and tests need no full frame API.
import type { OrcaFrameApi } from 'orca/frame';

export type DeckPanelBridge = Pick<OrcaFrameApi, 'plugin' | 'on' | 'locale'> & {
  readonly shell?: OrcaFrameApi['shell'];
};
