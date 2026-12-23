import { create } from "zustand";
import { persist } from "zustand/middleware";

export const PROFILE_NAME_MAX_LENGTH = 80;

type ProfileState = {
  name: string;
  setName: (name: string) => void;
};

/**
 * Who uses the app. Kept apart from the settings store so that it is never part of a bug report. It
 * syncs like a setting (src/sync/values.ts).
 */
export const useProfileStore = create<ProfileState>()(
  persist(
    (set) => ({
      name: "",
      setName: (name) => set({ name: name.slice(0, PROFILE_NAME_MAX_LENGTH) })
    }),
    {
      name: "barefoot-blender-profile",
      merge: (persisted, current) => {
        const name = (persisted as Partial<ProfileState> | undefined)?.name;
        return typeof name === "string" ? { ...current, name: name.slice(0, PROFILE_NAME_MAX_LENGTH) } : current;
      }
    }
  )
);
