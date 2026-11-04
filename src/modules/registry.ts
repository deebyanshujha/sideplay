import type { ModuleDefinition } from "./contract";

// Ids are stable storage keys. The names are what the user sees.
export const modules: ModuleDefinition[] = [
  {
    id: "spotify",
    name: "Music",
    description: "Spotify: your account, or the embedded player",
    load: () => import("../features/music/module").then((m) => m.musicModule),
  },
  {
    id: "youtube",
    name: "Video",
    description: "YouTube videos, search and queue",
    load: () => import("../features/video/module").then((m) => m.videoModule),
  },
];

export const moduleById = (id: string) => modules.find((m) => m.id === id);
