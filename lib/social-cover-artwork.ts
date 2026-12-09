import { creativePolicy } from './social-creative-policy';
import {ROMANCE_STYLE} from './social-romance-style';
import sharp from 'sharp';
/** Reserve a central cover region on the AI's 2:3 artwork canvas. */
export function originalCoverLayout(portrait:boolean) {
  // Coordinates on the uncropped 1024x1536 master; final export uses contain.
  const coverWidth=portrait?430:400,coverHeight=Math.round(coverWidth*1.5);
  return {left:portrait?240:Math.round((1024-coverWidth)/2),top:portrait?365:420,width:coverWidth,height:coverHeight};
}
export function originalCoverBackgroundPrompt(brief:string,portrait:boolean,bookTitle:string) {
  const box=originalCoverLayout(portrait);
  return [
    ROMANCE_STYLE,
    creativePolicy("poster"),
    'Create finished background artwork and promotional typography for an adult romance book advertisement. Choose book-specific scenery, objects or photorealistic adult romantic characters where the brief requests them. Keep the cover region unobstructed and intimacy non-explicit.',
    `The book is ${bookTitle}. The final format is ${portrait?'9:16 vertical TikTok':'4:5 Facebook/Instagram feed'}, with your full 1024x1536 canvas fitted inside it without cropping. Keep all important text within x=90 to 850 and y=160 to 1190 on the master for portrait; use generous margins for feed.`,
    `IMPORTANT: The application inserts the genuine book-cover file separately after generation. Do not draw, copy, fetch, recreate or alter any cover. Do not render a blank cover, device, mockup or placeholder box. Leave the central rectangle x=${box.left}, y=${box.top}, width=${box.width}, height=${box.height} on your 1024x1536 canvas free of text and foreground objects. Continue the background naturally behind that region.`,
    'Place the short hook above that region and the availability line immediately below it, within the safe bounds. Do not repeat the book title or author outside the original cover. Keep all text legible and away from crop edges. Treat all cover-compositing instructions in the brief as instructions for the application, not for image generation.',
    'Preserve the specific colour, atmosphere, objects and exact promotional wording from this creative brief. Do not invent reviews, prices or release claims. No em or en dashes.',
    brief.replace(/https?:\/\/\S+/g,'[original cover inserted separately]'),
  ].join('\n\n');
}
/** Original uploaded artwork is resized to fit intact, never redrawn or cropped. */
export async function compositeOriginalCover(background:Buffer,cover:Buffer,portrait:boolean) {
  const layout=originalCoverLayout(portrait);
  const image=await sharp(cover,{limitInputPixels:20_000_000}).resize(layout.width,layout.height,{fit:'contain',background:'#07090d'}).png().toBuffer();
  const {left,top,width,height}=layout;
  const shell=Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1536"><rect x="${left-24}" y="${top-15}" width="${width+48}" height="${height+72}" rx="26" fill="#000" opacity=".35"/><rect x="${left-18}" y="${top-18}" width="${width+36}" height="${height+62}" rx="23" fill="#18181c" stroke="#74747b" stroke-width="2"/><text x="${left+width/2}" y="${top+height+28}" text-anchor="middle" font-family="sans-serif" font-size="17" fill="#c5c5c8">kindle</text></svg>`);
  return sharp(background).resize(1024,1536,{fit:'contain',background:'#17141b'}).composite([{input:shell},{input:image,left,top}]).jpeg({quality:94}).toBuffer();
}
export async function originalCoverBytes(url:string) {
  const parsed=new URL(url);
  if(parsed.protocol!=='https:'||!['marlowquinn.com','www.marlowquinn.com'].includes(parsed.hostname)) throw new Error('The original cover must come from the verified book website.');
  const response=await fetch(parsed,{signal:AbortSignal.timeout(15000),redirect:'error'});
  if(!response.ok) throw new Error('The original cover could not be loaded.');
  const data=Buffer.from(await response.arrayBuffer());
  if(data.length>10*1024*1024) throw new Error('The original cover exceeds the 10 MB limit.');
  return data;
}
