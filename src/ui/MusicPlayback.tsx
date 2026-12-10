import { useEffect, useRef } from "react";
import { mediaUrl } from "../media/client";
import type { MusicAsset, MusicClip } from "../model/tracks";
import { musicPlaying } from "../model/tracks";

export function MusicPlayback(props: { clips: MusicClip[]; assets: MusicAsset[]; playheadMs: number; playing: boolean }) {
  const { clips, assets, playheadMs, playing } = props;
  const players = useRef<Record<string, HTMLAudioElement>>({});

  useEffect(() => {
    const live = new Set(clips.map((clip) => clip.id));
    for (const [id, audio] of Object.entries(players.current)) {
      if (!live.has(id)) {
        audio.pause();
        delete players.current[id];
      }
    }
    for (const clip of clips) {
      const asset = assets.find((item) => item.id === clip.assetId);
      if (!asset) continue;
      let audio = players.current[clip.id];
      if (!audio) {
        audio = new Audio(mediaUrl(asset.path));
        audio.preload = "auto";
        players.current[clip.id] = audio;
      }
      audio.volume = clip.gain;
      const source = musicPlaying(clip, playheadMs);
      if (playing && source !== null) {
        const target = source / 1000;
        if (Math.abs(audio.currentTime - target) > 0.25) audio.currentTime = target;
        if (audio.paused) void audio.play().catch(() => undefined);
      } else if (!audio.paused) {
        audio.pause();
      }
    }
  }, [assets, clips, playheadMs, playing]);

  useEffect(() => {
    const current = players.current;
    return () => {
      for (const audio of Object.values(current)) audio.pause();
    };
  }, []);

  return null;
}
