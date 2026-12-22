import { useId } from "react";

const cast = {
  archivist: ["Reel", "#57f5ca", "#138a83"],
  storyEditor: ["Plot", "#ffe887", "#db851b"],
  director: ["Maestro", "#fff7df", "#c39768"],
  cutter: ["Snip", "#def6ff", "#518edd"],
  captioner: ["Quill", "#e1c4ff", "#7846d2"],
  critic: ["Lens", "#ffbf83", "#df5636"],
} as const;
type Actor = keyof typeof cast;

export function Portrait({ actor }: { actor: Actor }) {
  const [name] = cast[actor];
  return <svg className="portrait" data-actor={actor} role="img" aria-label={name} viewBox="-59 -63 118 118"><Head actor={actor}/></svg>;
}

function Head({ actor }: { actor: Actor }) {
  const id = useId().replace(/[^a-z0-9]/gi, "");
  const [, light, dark] = cast[actor];
  const shell = 'url(#' + id + ')';
  return <g>
    <defs>
      <radialGradient id={id} cx=".34" cy=".12" r=".91">
        <stop stopColor="white"/><stop offset=".32" stopColor={light}/><stop offset=".93" stopColor={dark}/><stop offset="1" stopColor={light}/>
      </radialGradient>
      <linearGradient id={id+'v'} x2=".32" y2="1">
        <stop stopColor="#626587"/><stop offset=".46" stopColor="#12142d"/><stop offset="1" stopColor="#252342"/>
      </linearGradient>
    </defs>
    {actor === "storyEditor" ? <path d="M0 -32v-28l27 8-27 8" fill={light} stroke={dark} strokeWidth="3"/> :
      actor === "cutter" ? <g fill="none" stroke={light} strokeWidth="5"><circle cx="-10" cy="-47" r="8"/><circle cx="10" cy="-47" r="8"/><path d="M-5 -41L6 -30M5 -41L-6 -30"/></g> :
      actor === "captioner" ? <path fill={shell} d="M-16 -27q6 -29 39 -32l-7 13 7 -1Q15 -29 -16 -27"/> :
      <><path d="M0 -32L9 -50" stroke={light} strokeWidth="4"/><circle cx="9" cy="-51" r="7" fill={shell}/></>}
    <rect x="-46" y="-36" width="92" height="78" rx={actor === 'archivist' ? 35 : 28} fill={shell}/>
    <rect x="-39" y="-24" width="78" height="52" rx="23" fill={'url(#'+id+'v)'} stroke={dark} strokeWidth="3"/>
    <path d="M-31 -10Q-26 -21 -9 -19" fill="none" stroke="white" opacity=".27" strokeWidth="3" strokeLinecap="round"/>
    {[-1,1].map(s=><g key={s}>
      <rect x={s*46-7} y="-11" width="14" height="27" rx="7" fill={shell}/>
      <rect x={s*15-5} y="-9" width="10" height="22" rx="5" fill={light}/>
      <ellipse cx={s*25} cy="12" rx="4" ry="2" fill={light} opacity=".48"/>
    </g>)}
    <path d="M-4 10Q0 15 4 10" fill="none" stroke={light} strokeWidth="2" strokeLinecap="round"/>
    {actor === "director" && <g stroke="#282439" fill="none" strokeWidth="6">
      <path d="M-49 2C-52 -56 52 -56 49 2M48 5Q50 32 20 29"/>
      <rect x="15" y="26" width="9" height="5" rx="2" fill={light} strokeWidth="3"/>
      {[-51,43].map(x=><rect key={x} x={x} y="-12" width="8" height="32" rx="4" fill={light}/>)}
    </g>}
    {actor === "critic" && <circle cx="15" cy="2" r="17" stroke={light} fill="none" strokeWidth="3"/>}
    {actor === "archivist" && <g fill={shell} stroke={dark} strokeWidth="2"><circle cx="-21" cy="-37" r="17"/>{[0,90,180,270].map(a=><circle key={a} transform={'rotate('+a+' -21 -37)'} cx="-21" cy="-46" r="4" fill="#173644"/>)}</g>}
  </g>;
}

const lineup = Object.keys(cast) as Actor[];
const positions = [[73,158,.88,-9],[174,134,.94,-5],[311,108,1.32,4],[448,138,.94,6],[550,150,.93,-6],[650,164,.82,9]] as const;

export function CrewArt() {
  const sun = useId().replace(/[^a-z0-9]/gi, "");
  return <svg className="crew-art" viewBox="0 0 720 280" aria-hidden="true" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id={sun} x2="0" y2="1">
        <stop stopColor="var(--studio-sky)" />
        <stop offset="1" stopColor="var(--studio-horizon)" />
      </linearGradient>
      <clipPath id={sun+'disc'}><circle cx="320" cy="120" r="108" /></clipPath>
    </defs>
    <g clipPath={'url(#'+sun+'disc)'} fill={'url(#'+sun+')'}>
      <path d="M210 12H430V56H210Z M210 59H430V71H210Z M210 75H430V86H210Z M210 91H430V101H210Z M210 107H430V116H210Z M210 123H430V131H210Z M210 139H430V146H210Z M210 155H430V161H210Z"/>
    </g>
    <path d="M4 194Q320 -139 710 195M44 190Q300 -99 676 185" stroke="var(--studio-orbit)" opacity=".42" strokeDasharray="4 7" fill="none"/>
    {positions.map(([x,y,s,r],i)=><g key={x} transform={`translate(${x} ${y}) rotate(${r}) scale(${s})`}>
      <rect x="-31" y="30" width="62" height="66" rx="25" fill={cast[lineup[i]!][2]}/>
      <Head actor={lineup[i]!}/>
      {i===2 && <><path d="M-18 42L18 58V42L-18 58Z" fill="#26223c"/><path d="M24 68L65 -16" stroke="#fff8d8" strokeLinecap="round" strokeWidth="4"/><circle cx="65" cy="-16" r="5" fill="white"/></>}
    </g>)}
    <path d="M12 285L55 207Q364 173 666 207L713 285" fill="#191932" stroke="#9489de" strokeWidth="3"/>
    {positions.map(([x],i)=><g key={x} transform={`translate(${x} ${i===2?189:202})`}>
      <ellipse cx="-21" cy="0" rx="15" ry="12" fill={cast[lineup[i]!][1]}/>
      <ellipse cx="25" cy="0" rx="15" ry="12" fill={cast[lineup[i]!][1]}/>
    </g>)}
    {Array.from({length:48},(_,i)=><rect key={i} x={64+12.3*i} y={235-9*Math.sin(i*2)*Math.sin(i*.3)} width="7" height={24+18*Math.sin(i*2)*Math.sin(i*.3)} rx="3.5" fill={cast[lineup[Math.floor(i/8)]!][1]}/>)}
    {[[84,65],[224,36],[494,57],[630,94],[393,30],[22,123]].map(([x,y])=><path key={x} transform={`translate(${x} ${y})`} d="M0 -9Q0 0 8 0Q0 0 0 9Q0 0 -8 0Q0 0 0 -9" fill="var(--studio-orbit)"/>)}
  </svg>;
}
