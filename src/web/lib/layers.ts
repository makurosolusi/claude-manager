// The app's z-index classes, one per step of the scale in layers.css. Use these, never a literal z-30/40/50.

/** Stacking classes: raised < sticky < nav < overlay < toast. Menus, popovers and tooltips use the top layer instead. */
export const Z = {
  raised: "z-(--z-raised)",
  sticky: "z-(--z-sticky)",
  nav: "z-(--z-nav)",
  overlay: "z-(--z-overlay)",
  toast: "z-(--z-toast)",
} as const;
