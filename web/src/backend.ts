import * as real from "./api";
import * as demo from "./demo";

export const DEMO = import.meta.env.VITE_DEMO === "1";
const b = DEMO ? demo : real;
export const api = b.api as typeof real.api;
export const session = b.session as typeof real.session;
export const flushOutbox = b.flushOutbox;
export type { Account, Folder, MessageRow, MessageFull, AdminAccount, AdminUser, AccountInput, UserInput, Signature, Company, Scheduled, SearchFilters, AttachmentInfo, SendMail, Template, Rule, DiskInfo } from "./api";
