import type { FamilyApp } from "barefoot-design";
import blenderBadge from "../assets/badges/blender.webp";
import choptimaBadge from "../assets/badges/choptima.webp";
import plannerBadge from "../assets/badges/planner.webp";

/** The Barefoot apps for the app switcher, this one first. Only the others have a link. */
export const BAREFOOT_APPS: readonly FamilyApp[] = [
  { name: "Barefoot Blender", short: "Blender", does: "Gas blending", badge: blenderBadge },
  {
    name: "Barefoot Choptima",
    short: "Choptima",
    does: "Rebreather checklist",
    badge: choptimaBadge,
    href: "https://choptima.barefootdive.app/"
  },
  {
    name: "Barefoot Planner",
    short: "Planner",
    does: "Dive planning",
    badge: plannerBadge,
    href: "https://planner.barefootdive.app/"
  }
];
