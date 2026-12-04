"use client";

import { ContactLoader } from "./ContactLoader";
import { CvPreviewLoader } from "./CvPreviewLoader";
import { HomeEnhancer } from "./HomeEnhancer";

// The home page's three loaders under one client reference, so the page data
// names one component instead of three. Each renders nothing and finds its own
// markup; one whose markup is not in the page does nothing. The order is the
// order they had in the page: the hero's Preview CV, the contact form, the motion.
export function PageLoaders() {
  return (
    <>
      <CvPreviewLoader />
      <ContactLoader />
      <HomeEnhancer />
    </>
  );
}
