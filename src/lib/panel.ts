/**
 * The server configuration panel.
 *
 * The implementation lives in the `src/lib/panel/` folder — `builders.ts`
 * renders the containers, `button.ts` / `select.ts` / `modal.ts` handle the
 * three interaction kinds. This file stays the public entry point so the
 * existing imports (`from "../lib/panel"`) keep working.
 */
export {
  buildComingSoonPanel,
  buildMainMenu,
  buildProtectPanel,
  buildStatusPanel,
  buildVerifyEditModal,
  buildVerifyPanel,
  buildVerifyPublicContainer,
} from "./panel/builders";
export { handlePanelButton, protectButtonAction } from "./panel/button";
export { handlePanelModal } from "./panel/modal";
export { handlePanelSelect } from "./panel/select";
