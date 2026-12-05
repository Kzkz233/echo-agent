import { randomInt } from 'node:crypto';
import sharp from 'sharp';

export async function makeVisionChallenge() {
  const palette = [
    ['red', '#ff0000'], ['blue', '#0000ff'], ['green', '#008000'],
    ['yellow', '#ffff00'], ['black', '#000000'], ['white', '#ffffff'],
  ];
  const bands = Array.from({ length: 3 }, () => palette.splice(randomInt(palette.length), 1)[0]);
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="288" height="128">' +
    bands.map(([, color], i) => `<rect x="${96 * i}" width="96" height="128" fill="${color}"/>`).join('') + '</svg>';
  return { png: (await sharp(Buffer.from(svg)).png().toBuffer()).toString('base64'), answer: bands.map(([name]) => name).join(' ') };
}
