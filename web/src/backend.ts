import * as real from "./api";
import * as demo from "./demo";

export const DEMO = import.meta.env.VITE_DEMO === "1";
const b = DEMO ? demo : real;
export const api = b.api;
export const session = b.session;
export const flushOutbox = b.flushOutbox;
export type { Account, Folder, MessageRow, MessageFull } from "./api";
