// The 100 manager names (host/manager.people.ts), each with one fixed look: 50 men, 50 women, 35 of them with a hijab (T-1951, approved drawings).

export type SkinId = "a" | "b" | "c" | "d";
export type BackId = "peach" | "blue" | "cream" | "sage" | "lilac" | "rose";
export type SuitId = "navy" | "charcoal" | "blue" | "grey" | "maroon" | "green" | "sand";
export type HairId = "black" | "brown" | "grey";
export type ClothId = "cream" | "rose" | "navy" | "sage" | "maroon" | "mustard" | "lilac" | "teal" | "grey" | "white";
export type Wear = "tie" | "open" | "blouse" | "batik" | "knit" | "bow";
export type ManStyle = "side" | "quiff" | "fade" | "curly" | "wavy" | "peci" | "crop";
export type WomanStyle = "long" | "bob" | "bun" | "tail";
export type ScarfStyle = "tucked" | "drape" | "wrap" | "long";

export interface Look {
  skin: SkinId; back: BackId; suit: SuitId; wear: Wear; tie: string;
  hair?: HairId; man?: ManStyle; beard?: "full" | "soft"; woman?: WomanStyle; scarf?: ScarfStyle; cloth?: ClothId; glasses?: boolean;
}

const RED = "#e2603f", GOLD = "#e0b04c", SKY = "#5aa5d6", WINE = "#a33b52", LEAF = "#5b9a7c", SAND = "#f3dcae", WHEAT = "#f1cf94", AMBER = "#e7b56a", MILK = "#fff3d9";
type Entry = [name: string, look: Look];
/** A man: skin, ground, suit, wear, colour of the tie or pattern, hair, then "full"/"soft" beard, "glasses", "brown"/"grey" hair. */
const man = (name: string, skin: SkinId, back: BackId, suit: SuitId, wear: Wear, tie: string, style: ManStyle, extra = ""): Entry => [name, {
  skin, back, suit, wear, tie, man: style, glasses: extra.includes("glasses"),
  beard: extra.includes("full") ? "full" : extra.includes("soft") ? "soft" : undefined, hair: extra.includes("brown") ? "brown" : extra.includes("grey") ? "grey" : undefined,
}];
/** A woman with a hijab: its style and colour. */
const hij = (name: string, skin: SkinId, back: BackId, suit: SuitId, wear: Wear, tie: string, scarf: ScarfStyle, cloth: ClothId, extra = ""): Entry => [name, { skin, back, suit, wear, tie, scarf, cloth, glasses: !!extra }];
/** A woman without one: her hair. */
const wom = (name: string, skin: SkinId, back: BackId, suit: SuitId, wear: Wear, tie: string, woman: WomanStyle, extra = ""): Entry => [name, { skin, back, suit, wear, tie, woman, glasses: extra.includes("glasses"), hair: extra.includes("brown") ? "brown" : undefined }];

const MEN: Entry[] = [
  man("malik", "b", "blue", "navy", "tie", RED, "side", "soft"), man("fahmi", "b", "peach", "charcoal", "tie", RED, "peci", "full"),
  man("jun", "a", "cream", "blue", "knit", RED, "crop"), man("bayu", "c", "sage", "sand", "batik", SAND, "fade"),
  man("rony", "c", "blue", "grey", "tie", RED, "quiff"), man("bagas", "c", "peach", "blue", "tie", GOLD, "crop", "full"),
  man("nico", "a", "sage", "charcoal", "open", RED, "wavy", "brown"), man("sayid", "b", "cream", "green", "open", GOLD, "peci", "full glasses"),
  man("keano", "a", "rose", "navy", "bow", WINE, "quiff", "brown"), man("noah", "d", "blue", "charcoal", "tie", SKY, "curly"),
  man("alit", "c", "peach", "maroon", "batik", WHEAT, "side", "glasses"), man("dimas", "b", "lilac", "blue", "open", RED, "fade", "soft"),
  man("arif", "b", "sage", "navy", "tie", GOLD, "peci"), man("rizky", "a", "peach", "green", "open", GOLD, "side"),
  man("adit", "a", "blue", "maroon", "knit", RED, "quiff", "glasses"), man("yoga", "c", "cream", "green", "batik", SAND, "crop", "soft"),
  man("hendra", "b", "peach", "charcoal", "tie", SKY, "side", "grey"), man("galih", "c", "lilac", "navy", "open", RED, "curly"),
  man("reza", "b", "rose", "charcoal", "tie", WINE, "wavy", "full"), man("ilham", "a", "sage", "grey", "open", RED, "peci", "soft"),
  man("fajar", "b", "cream", "blue", "tie", RED, "quiff", "soft"), man("surya", "d", "peach", "navy", "tie", GOLD, "fade", "full"),
  man("wahyu", "c", "blue", "sand", "open", RED, "side", "full glasses"), man("agus", "c", "sage", "blue", "batik", SAND, "peci", "soft"),
  man("budi", "b", "blue", "sand", "tie", WINE, "fade", "grey glasses"), man("andi", "a", "lilac", "charcoal", "knit", RED, "crop", "full"),
  man("joko", "c", "rose", "charcoal", "batik", AMBER, "peci"), man("eko", "b", "peach", "grey", "knit", RED, "curly", "glasses"),
  man("dedi", "c", "cream", "maroon", "tie", GOLD, "quiff", "full"), man("rama", "a", "blue", "green", "tie", GOLD, "wavy"),
  man("rangga", "c", "sage", "charcoal", "tie", RED, "wavy", "soft"), man("satria", "b", "peach", "navy", "batik", AMBER, "quiff"),
  man("bima", "d", "cream", "blue", "open", GOLD, "crop", "full"), man("ivan", "a", "rose", "grey", "tie", SKY, "side", "brown glasses"),
  man("kevin", "a", "lilac", "navy", "tie", SKY, "crop"), man("farhan", "b", "blue", "green", "knit", RED, "side", "full"),
  man("hafiz", "a", "cream", "charcoal", "open", RED, "peci", "glasses"), man("yusuf", "b", "rose", "blue", "tie", GOLD, "peci", "full"),
  man("umar", "d", "sage", "maroon", "tie", GOLD, "fade", "soft"), man("zaki", "b", "lilac", "green", "tie", SKY, "curly", "soft"),
  man("hasan", "c", "peach", "grey", "open", RED, "side", "grey full"), man("ridho", "a", "sage", "navy", "knit", RED, "fade", "glasses"),
  man("teguh", "d", "blue", "sand", "batik", MILK, "side"), man("irfan", "b", "cream", "maroon", "open", GOLD, "crop", "glasses"),
  man("aldi", "a", "peach", "blue", "bow", WINE, "wavy", "brown"), man("gilang", "c", "rose", "green", "tie", GOLD, "fade", "glasses"),
  man("raka", "b", "sage", "maroon", "knit", RED, "wavy", "soft"), man("tegar", "d", "lilac", "grey", "tie", RED, "crop"),
  man("candra", "a", "blue", "charcoal", "batik", AMBER, "curly", "brown"), man("yudha", "c", "cream", "navy", "tie", RED, "quiff", "glasses"),
];
const WOMEN: Entry[] = [
  hij("lena", "a", "peach", "navy", "blouse", GOLD, "tucked", "cream"), wom("lisa", "a", "blue", "charcoal", "open", GOLD, "long", "brown"),
  hij("inno", "b", "sage", "charcoal", "blouse", GOLD, "drape", "rose"), hij("amel", "a", "cream", "blue", "blouse", GOLD, "wrap", "navy"),
  wom("april", "b", "rose", "navy", "open", RED, "bob"), hij("aisyah", "a", "blue", "maroon", "blouse", GOLD, "tucked", "white"),
  hij("zahra", "b", "peach", "green", "blouse", GOLD, "drape", "teal"), hij("nadia", "a", "lilac", "grey", "blouse", WINE, "wrap", "lilac", "glasses"),
  hij("siti", "c", "cream", "navy", "blouse", GOLD, "long", "maroon"), wom("laras", "b", "sage", "maroon", "batik", WHEAT, "bun"),
  hij("hana", "a", "rose", "charcoal", "blouse", GOLD, "tucked", "sage"), hij("dewi", "c", "blue", "sand", "blouse", LEAF, "drape", "mustard"),
  hij("putri", "a", "sage", "navy", "blouse", GOLD, "wrap", "rose"), wom("ayu", "c", "peach", "green", "batik", SAND, "bun"),
  hij("rina", "b", "blue", "charcoal", "blouse", GOLD, "tucked", "maroon", "glasses"), wom("maya", "d", "cream", "maroon", "open", GOLD, "long"),
  hij("intan", "a", "peach", "maroon", "blouse", GOLD, "drape", "grey"), hij("fitri", "b", "lilac", "navy", "blouse", GOLD, "long", "sage"),
  hij("nisa", "a", "cream", "green", "blouse", GOLD, "wrap", "teal", "glasses"), hij("rara", "a", "blue", "navy", "blouse", WINE, "drape", "lilac"),
  hij("wulan", "c", "sage", "grey", "blouse", WINE, "tucked", "navy"), wom("citra", "b", "lilac", "blue", "open", GOLD, "tail"),
  hij("kartika", "b", "peach", "maroon", "batik", WHEAT, "tucked", "cream"), hij("ratna", "c", "rose", "charcoal", "blouse", GOLD, "drape", "maroon"),
  hij("sari", "b", "cream", "sand", "batik", MILK, "tucked", "teal"), wom("indah", "a", "peach", "grey", "open", RED, "bun", "brown glasses"),
  wom("mega", "c", "blue", "navy", "open", GOLD, "bob", "glasses"), wom("bella", "a", "sage", "maroon", "open", GOLD, "tail", "brown"),
  hij("tiara", "a", "lilac", "charcoal", "blouse", GOLD, "tucked", "rose"), hij("salma", "b", "blue", "green", "blouse", GOLD, "wrap", "white"),
  hij("naila", "a", "rose", "navy", "blouse", GOLD, "drape", "cream"), hij("khadijah", "b", "sage", "charcoal", "blouse", GOLD, "long", "navy"),
  hij("fatimah", "a", "cream", "charcoal", "blouse", GOLD, "long", "teal"), hij("aulia", "b", "peach", "blue", "blouse", GOLD, "tucked", "lilac", "glasses"),
  hij("syifa", "a", "blue", "grey", "blouse", LEAF, "wrap", "mustard"), hij("annisa", "c", "lilac", "maroon", "blouse", GOLD, "drape", "white"),
  hij("rahma", "b", "rose", "green", "blouse", GOLD, "wrap", "sage"), hij("halimah", "c", "peach", "navy", "blouse", GOLD, "long", "grey", "glasses"),
  hij("maryam", "a", "sage", "blue", "blouse", GOLD, "drape", "navy"), hij("safira", "a", "cream", "navy", "blouse", GOLD, "tucked", "mustard"),
  hij("alya", "b", "blue", "charcoal", "blouse", GOLD, "wrap", "rose", "glasses"), wom("dinda", "a", "cream", "green", "open", GOLD, "bob", "brown"),
  wom("vina", "b", "peach", "blue", "open", RED, "long"), wom("tika", "c", "lilac", "charcoal", "open", GOLD, "tail", "glasses"),
  hij("yuni", "b", "sage", "sand", "batik", MILK, "tucked", "maroon"), wom("rini", "a", "rose", "navy", "batik", AMBER, "long"),
  hij("nurul", "a", "blue", "navy", "blouse", GOLD, "long", "cream"), hij("hanifah", "b", "lilac", "green", "blouse", GOLD, "tucked", "grey"),
  hij("zulfa", "a", "peach", "charcoal", "blouse", GOLD, "wrap", "maroon"), wom("keisha", "d", "blue", "sand", "open", GOLD, "bob"),
];

/** A manager whose own face is not known. None of the names looks like this. */
export const HOUSE_LOOK: Look = { skin: "b", back: "lilac", suit: "navy", wear: "tie", tie: GOLD, man: "side" };

/** Name → look. A Map, so a name such as "constructor" from another computer finds nothing. */
export const LOOKS: ReadonlyMap<string, Look> = new Map(MEN.flatMap((m, i) => [m, WOMEN[i]!]));
