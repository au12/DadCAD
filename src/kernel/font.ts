// The text font, read with opentype.js (the letters' outlines are turned into solids in text.ts, by the kernel).
import opentype from "opentype.js";

export async function loadFont(url: string): Promise<any> {
  const data = await (await fetch(url)).arrayBuffer();
  return opentype.parse(data);
}
