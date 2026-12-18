// The English call-name pool (the default) and how each Indonesian animal translates to it (manager.animals.ts keeps the Indonesian pool).

/** "name emoji" entries separated by "|"; every name is a lowercase single word. */
export const RAW_EN = `parrot 🦜|octopus 🐙|goat 🐐|eagle 🦅|otter 🦦|turkey 🦃|gull 🐦|snake 🐍|cat 🐈|dog 🐕|cow 🐄|buffalo 🐃|horse 🐎|sheep 🐑|pig 🐖|elephant 🐘|tiger 🐅|lion 🦁|leopard 🐆|rhino 🦏
|giraffe 🦒|zebra 🦓|monkey 🐒|orangutan 🦧|gorilla 🦍|bear 🐻|panda 🐼|deer 🦌|bull 🐂|camel 🐪|kangaroo 🦘|koala 🐨|hedgehog 🦔|squirrel 🐿️|fox 🦊|wolf 🐺|bat 🦇|skunk 🦨|rabbit 🐇|rat 🐁
|hamster 🐹|dolphin 🐬|whale 🐋|shark 🦈|squid 🦑|shrimp 🦐|crab 🦀|lobster 🦞|fish 🐟|clownfish 🐠|pufferfish 🐡|turtle 🐢|crocodile 🐊|chameleon 🦎|lizard 🦎|komodo 🦎|frog 🐸|toad 🐸|chicken 🐓|duck 🦆
|swan 🦢|dove 🕊️|owl 🦉|flamingo 🦩|cockatoo 🦜|peacock 🦚|penguin 🐧|sparrow 🐦|crow 🐦|starling 🐦|robin 🐦|falcon 🦅|hawk 🦅|cassowary 🐦|chick 🐣|butterfly 🦋|bee 🐝|ant 🐜|beetle 🪲|cockroach 🪳
|mosquito 🦟|fly 🪰|cricket 🦗|grasshopper 🦗|dragonfly 🦗|spider 🕷️|scorpion 🦂|snail 🐌|worm 🪱|caterpillar 🐛|firefly 🪲|beaver 🦫|pangolin 🦔|gibbon 🐒|baboon 🐒|boar 🐗|warthog 🐗|seal 🦭|moose 🫎|llama 🦙`;

/** The English name of an Indonesian animal where there is a direct translation; the others get the next free English name. */
export const ID_TO_EN: Readonly<Record<string, string>> = {
  kambing: "goat", kucing: "cat", anjing: "dog", sapi: "cow", kerbau: "buffalo", kuda: "horse", domba: "sheep", babi: "pig", gajah: "elephant", harimau: "tiger",
  singa: "lion", macan: "leopard", badak: "rhino", jerapah: "giraffe", monyet: "monkey", gorila: "gorilla", beruang: "bear", rusa: "deer", banteng: "bull", unta: "camel",
  kanguru: "kangaroo", landak: "hedgehog", bajing: "squirrel", rubah: "fox", serigala: "wolf", kelelawar: "bat", musang: "skunk", kelinci: "rabbit", tikus: "rat", marmut: "hamster",
  paus: "whale", hiu: "shark", gurita: "octopus", cumi: "squid", udang: "shrimp", kepiting: "crab", ikan: "fish", badut: "clownfish", buntal: "pufferfish", penyu: "turtle",
  buaya: "crocodile", bunglon: "chameleon", kadal: "lizard", ular: "snake", katak: "frog", kodok: "toad", ayam: "chicken", bebek: "duck", angsa: "swan", merpati: "dove",
  elang: "eagle", pungguk: "owl", kakatua: "cockatoo", beo: "parrot", merak: "peacock", kalkun: "turkey", pinguin: "penguin", camar: "gull", pipit: "sparrow", gagak: "crow",
  jalak: "starling", kutilang: "robin", rajawali: "falcon", kasuari: "cassowary", maleo: "chick", kupu: "butterfly", lebah: "bee", semut: "ant", kumbang: "beetle", kecoa: "cockroach",
  nyamuk: "mosquito", lalat: "fly", jangkrik: "cricket", belalang: "grasshopper", capung: "dragonfly", laba: "spider", kalajengking: "scorpion", siput: "snail", cacing: "worm", ulat: "caterpillar",
  kunang: "firefly", trenggiling: "pangolin", owa: "gibbon", lutung: "baboon", celeng: "boar", babirusa: "warthog", dugong: "seal",
};
