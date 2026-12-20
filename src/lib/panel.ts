/**
 * The server configuration panel.
 *
 * The implementation lives in the `src/lib/panel/` folder — `builders.ts`
 * renders the containers, `sections.ts` registers the eight pages, and
 * `button.ts` / `select.ts` / `modal.ts` handle the three interaction kinds.
 * This file stays the public entry point so the existing imports keep working.
 */
export {
  buildComingSoonPanel,
  buildMainMenu,
  buildProtectPanel,
  buildStatusPanel,
  buildVerifyEditModal,
  buildVerifyPanel,
  buildVerifyPublicContainer,
  buildVerifySetupModal,
  buildVerifySetupPicker,
} from "./panel/builders";
export {
  clearVerifyDraft,
  getVerifyDraft,
  setVerifyDraft,
  type VerifyDraft,
} from "./panel/draft";
export {
  PANEL_SECTIONS,
  findPanelSection,
  findPanelSectionByRefresh,
  type PanelContext,
  type PanelSection,
} from "./panel/sections";
export {
  buildAlertsPanel,
  buildAlertsAddPicker,
  handleAlertsButton,
  handleAlertsModal,
  handleAlertsSelect,
} from "./panel/sections/alerts";
export {
  buildExecutorPanel,
  buildExecutorAddPicker,
  handleExecutorButton,
  handleExecutorModal,
  handleExecutorSelect,
} from "./panel/sections/executor";
export {
  buildJoinPanel,
  buildJoinSetupPicker,
  handleJoinButton,
  handleJoinModal,
} from "./panel/sections/join";
export { buildConfigPanel } from "./panel/sections/config";
export { buildCleanupPanel, handleCleanupButton } from "./panel/sections/cleanup";
export { handlePanelButton, protectButtonAction } from "./panel/button";
export { handlePanelModal } from "./panel/modal";
export { handlePanelSelect } from "./panel/select";
