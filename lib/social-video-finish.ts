import sharp from 'sharp';
import {validateVideoLines,type VideoLines} from './social-video-overlays';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const run=promisify(execFile);
const esc=(s:string)=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]!));
function lines(s:string,max=19){const out:string[]=[];let line='';for(const word of s.trim().split(/\s+/)){if(line&&line.length+word.length+1>max){out.push(line);line=word;}else line+=(line?' ':'')+word;}if(line)out.push(line);return out;}
function text(s:string,y:number,size:number){const rows=lines(s,24);const fitted=Math.min(size,Math.floor(750/(Math.max(...rows.map(l=>l.length),1)*.68)),Math.floor(250/Math.max(rows.length,1))-12);return rows.map((l,i)=>'<text x="490" y="'+(y+i*(fitted+12))+'" text-anchor="middle" font-family="sans-serif" font-weight="bold" font-size="'+fitted+'" fill="white">'+esc(l)+'</text>').join('');}
function svg(body:string){return Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920">'+body+'</svg>');}
export async function finishCinematicVideo(source:Buffer,beats:VideoLines,cover:Buffer|null,cta:string,audio:Buffer){
 const verified=validateVideoLines(beats);
 const dir=await mkdtemp(join(tmpdir(),'social-finish-'));
 try{
 const input=join(dir,'source.mp4'),overlays=verified.map((_,i)=>join(dir,'beat-'+i+'.png')),end=join(dir,'end.png'),music=join(dir,'music.m4a'),output=join(dir,'out.mp4');
 const artwork=verified.map(beat=>svg('<rect x="65" y="1040" width="850" height="330" rx="28" fill="#100c16" fill-opacity=".82"/>'+text(beat,1125,58)));
 const ffmpeg=join(process.cwd(),'node_modules','@ffmpeg-installer','linux-x64','ffmpeg');
 await writeFile(input,source);
 const still=join(dir,'story-still.jpg');
 await run(ffmpeg,['-y','-ss','2','-i',input,'-frames:v','1',still],{timeout:30000,maxBuffer:1024*1024});
 const background=await sharp(await readFile(still)).resize(1080,1920,{fit:'cover'}).blur(18).modulate({brightness:.42}).jpeg().toBuffer();
 const card=svg('<rect width="1080" height="1920" fill="#170f20" opacity=".24"/>'+(cover?'<rect x="210" y="300" width="560" height="850" rx="40" fill="#171719" stroke="#777" stroke-width="4"/><text x="490" y="1125" text-anchor="middle" fill="#aaa" font-family="sans-serif" font-size="24">kindle</text>'+text(cta,1280,46):text(cta,900,58)));
 const layers: {input:Buffer;left?:number;top?:number}[]=[{input:card}];
 if(cover){const image=await sharp(cover).resize(510,770,{fit:'contain',background:'#171719'}).png().toBuffer();layers.push({input:image,left:235,top:325});}
 await Promise.all([writeFile(music,audio),...artwork.map((art,i)=>sharp(art).png().toFile(overlays[i])),sharp(background).composite(layers).png().toFile(end)]);
 await run(ffmpeg,['-y','-i',input,'-loop','1','-i',overlays[0],'-loop','1','-i',overlays[1],'-loop','1','-i',overlays[2],'-loop','1','-i',end,'-stream_loop','-1','-i',music,'-filter_complex',"[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,fps=30,setsar=1,trim=duration=10,setpts=PTS-STARTPTS[v];[v][1:v]overlay=enable='lt(t,3)'[a];[a][2:v]overlay=enable='gte(t,3)*lt(t,7)'[d];[d][3:v]overlay=enable='gte(t,7)'[e];[e]format=yuv420p[b];[4:v]fps=30,setsar=1,trim=duration=5,setpts=PTS-STARTPTS,format=yuv420p[c];[b][c]concat=n=2:v=1:a=0[out]",'-map','[out]','-map','5:a:0','-t','15','-c:v','libx264','-preset','veryfast','-crf','23','-pix_fmt','yuv420p','-c:a','aac','-af','afade=t=in:st=0:d=0.4,afade=t=out:st=14:d=1','-movflags','+faststart','-threads','2',output],{timeout:180000,maxBuffer:1024*1024});
 return await readFile(output);
 }finally{await rm(dir,{recursive:true,force:true});}
}
