import { create } from "zustand";
import { persist } from "zustand/middleware";

export const PROFILE_NAME_MAX_LENGTH = 80;

type ProfileState = {
  name: string;
  setName: (name: string) => void;
};

/**
 * Who uses this device. Kept apart from the settings store because the name never leaves the device:
 * it is not part of a bug report, and settings may be copied between devices while this may not.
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
