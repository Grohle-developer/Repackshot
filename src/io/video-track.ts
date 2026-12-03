// What a video file is made of (phase N1): one video track and its encoded frames, as the browser's encoder
// (WebCodecs) hands them out; N7: and a sound track with its packets, when the video has sound. The muxers (io/webm.ts, io/mp4.ts) write them into a file; nothing here knows how the
// frames were encoded.

/** The codec of a track: what the frames are. */
export type TrackCodec = 'VP9' | 'VP8' | 'H264';

export interface VideoTrackInfo {
  codec: TrackCodec;
  width: number;
  height: number;
  /** Frames per second, a whole number. */
  fps: number;
  /** The codec's configuration record (H.264: the `avcC` box's payload, from the encoder's decoder configuration). */
  description?: Uint8Array;
}

/** One encoded frame, in decoding order. */
export interface EncodedVideoFrame {
  data: Uint8Array;
  /** Presentation time and duration, microseconds. */
  timestampUs: number;
  durationUs: number;
  key: boolean;
}

/** N7: the codec of a sound track: Opus in WebM, AAC (low complexity) in MP4. */
export type SoundCodec = 'OPUS' | 'AAC';

/** N7: one sound track: its packets in order, which follow one another without gaps from the start of the file. */
export interface SoundTrack {
  codec: SoundCodec;
  /** Samples a second, and channels. */
  sampleRate: number;
  channels: number;
  /** The codec's configuration record: Opus, its `OpusHead`; AAC, its `AudioSpecificConfig`. */
  description: Uint8Array;
  /** Samples the encoder put before the first one of the sound (its delay): a player leaves them out. */
  delay: number;
  /** Samples of sound the track has, without that delay. */
  samples: number;
  packets: readonly SoundPacket[];
}

export interface SoundPacket {
  data: Uint8Array;
  /** Samples it decodes to. */
  samples: number;
}
