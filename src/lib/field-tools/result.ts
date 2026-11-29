import type { CouncilView, UtilityGroup } from "@/lib/field-tools/lga";

export type AddressHit = {
  eziAddress: string;
  locality: string | null;
  lgaCode: string;
  postcode: string | null;
};

export type LookupBody =
  | { ok: false; message: string }
  | { ok: true; kind: "choices"; message: string; candidates: AddressHit[] }
  | {
      ok: true;
      kind: "result";
      message: string | null;
      address: AddressHit | null;
      lgaCode: string | null;
      gazettedLgaName: string | null;
      lgaNameSource: "vicmap-table" | "stored" | "none";
      outsidePack: boolean;
      council: CouncilView | null;
      water: UtilityGroup;
      gas: UtilityGroup;
      electricity: UtilityGroup;
    };
