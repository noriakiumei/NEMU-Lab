export type CuePartner = { name: string; features: string };
export type CueConfig = CuePartner & { topics: string[]; save: boolean };

export type CueSnapshot = {
  revision: number;
  config: CueConfig | null;
  quiet: boolean;
  unavailable: boolean;
};
