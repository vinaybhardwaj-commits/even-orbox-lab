/**
 * The /dev routes lay fixture records over a case (made-up names, sample PAC, OT note and course). They run on a development server,
 * or on a production build started with ORBOX_SURGEON_DEV=1 (the lane checks). The real surfaces never read a fixture.
 */
export const devRoutesOpen = (): boolean => process.env.NODE_ENV !== "production" || process.env.ORBOX_SURGEON_DEV === "1";
