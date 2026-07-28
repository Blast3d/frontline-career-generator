import type { MapDef, Side } from "../data/types.js";

export interface TheaterAssetPreferences {
  convoy: Record<Side, {
    trucks: readonly string[];
    armor: readonly string[];
    mobileAaa: readonly string[];
  }>;
  aaa: Record<Side, {
    light: readonly string[];
    medium: readonly string[];
    heavy: readonly string[];
  }>;
  service: Record<Side, string>;
  airfield: {
    primaryHangar: string;
    secondaryHangar: string;
    tertiaryHangar: string;
  };
}

export const THEATER_PROFILES: Record<"eastern" | "western", TheaterAssetPreferences> = {
  eastern: {
    convoy: {
      allied: { trucks: ["gaz_aa"], armor: ["t34_76"], mobileAaa: [] },
      axis: { trucks: ["opel_blitz"], armor: ["pziii_l"], mobileAaa: [] }
    },
    aaa: {
      allied: {
        light: ["mg_61k"],
        medium: ["mg_61k"],
        heavy: ["zis5_52k"]
      },
      axis: { light: [], medium: ["flak37"], heavy: ["flak38"] }
    },
    service: { allied: "vvs", axis: "luftwaffe" },
    airfield: {
      primaryHangar: "arf_hangars_3",
      secondaryHangar: "arf_hangars_3",
      tertiaryHangar: "arf_hangars_3"
    }
  },
  western: {
    convoy: {
      allied: {
        trucks: ["us_cckw"],
        armor: ["us_m4a3"],
        mobileAaa: ["us_m16"]
      },
      axis: {
        trucks: ["opel_blitz"],
        armor: ["ger_pziv_h"],
        mobileAaa: ["axis_mobelwagen"]
      }
    },
    aaa: {
      allied: {
        light: ["us_m16"],
        medium: ["us_bofors"],
        heavy: []
      },
      axis: {
        light: ["axis_mobelwagen"],
        medium: ["flak37"],
        heavy: ["flak38"]
      }
    },
    service: { allied: "usaaf", axis: "luftwaffe" },
    airfield: {
      primaryHangar: "arf_eu_lufthangar",
      secondaryHangar: "arf_hangarbox",
      tertiaryHangar: "arf_hangararc"
    }
  }
};

export function theaterProfileForMap(map: MapDef): TheaterAssetPreferences {
  return THEATER_PROFILES[map.theaterProfile ?? "western"];
}
