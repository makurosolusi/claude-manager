// The app's z-index classes, one per step of the scale in layers.css. Use these, never a literal z-30/40/50.

/** Stacking classes: raised < sticky < nav < overlay < toast. Menus, popovers and tooltips use the top layer instead. */
export const Z = {
  raised: "z-(--z-raised)",
  sticky: "z-(--z-sticky)",
  nav: "z-(--z-nav)",
  overlay: "z-(--z-overlay)",
  toast: "z-(--z-toast)",
} as const;

/** On the root of a view where one picture fills the screen (the viewers, the picture editor): the floating robot stays away while one is there.
 * The update dialog uses it too, so the robot never lies on its buttons. */
export const FULL_PICTURE = { "data-full-picture": "" } as const;
export const FULL_PICTURE_SELECTOR = "[data-full-picture]";
