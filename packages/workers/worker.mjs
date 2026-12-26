import mod from "./plasma.wasm";
import { createPlasmaHibernatingDO, createPlasmaWorker } from "./runtime.mjs";

export const PlasmaWebSocketDO = createPlasmaHibernatingDO(mod);
export default createPlasmaWorker(mod);
