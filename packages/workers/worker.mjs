import mod from "./plasma.wasm";
import { createPlasmaWorker } from "./runtime.mjs";

export default createPlasmaWorker(mod);
