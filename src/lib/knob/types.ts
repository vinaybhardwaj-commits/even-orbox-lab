// The shapes of the knob menu (GET /api/anaes-record/knob-menu). The server builds it (menu.ts); nav.ts and the firmware read it.

/** The record entry of one tap, without `t`, `from` and `by` (the transport adds them). A pair of drugs is `entries`. */
export type KnobBody = { entry: Record<string, unknown> } | { entries: Record<string, unknown>[] };

export type ListNode = { kind: "list"; id: string; label: string; children: Node[] };
export type EntryNode = { kind: "entry"; id: string; label: string; line: string; body: KnobBody };
/** Press opens Confirm at `index`; turning moves through `options`; press stores. `field` of the first entry takes the chosen option. `line_template` holds `{v}` where the option goes. */
export type AdjustNode = { kind: "adjust"; id: string; label: string; body: KnobBody; field: "dose" | "volume_ml" | "units"; options: number[]; index: number; unit_label: string; line_template: string };
export type LastNode = { kind: "last" };
/** The read-only active-case row of the Case section (the knob never switches case). */
export type CaseNode = { kind: "case" };
/** A Home section: an icon (a Tabler icon name) and the nodes inside it. `direct`: the section holds one adjust node and a press or tap on Home opens its Confirm at once (the loss totals). */
export type SectionNode = { kind: "section"; id: string; label: string; icon: string; children: Node[]; direct?: true };
export type Node = ListNode | EntryNode | AdjustNode | LastNode | CaseNode | SectionNode;

export type Menu = { v: 2; vocab_version: number; caseId: string; case: { label: string }; offsets: number[]; /** The record is signed: every store is refused until it is reopened. Home says so. */ signed?: true; /** The baked fixture menu of an offline demo: its caseId starts with "demo:", which the gateway never accepts. */ demo?: true; /** Exactly nine sections, in ring order (index 0 = Drugs). */ home: SectionNode[] };
