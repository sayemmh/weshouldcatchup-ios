#!/usr/bin/env bash
# Makes the test friend's phrases with Piper and its "ljspeech" voice, which is public domain.
# Only needed when a phrase changes. Usage: ./make-sounds.sh <folder with the voice files>
#   pip install piper-tts
#   https://huggingface.co/rhasspy/piper-voices/tree/main/en/en_US/ljspeech/medium
set -euo pipefail
cd "$(dirname "$0")"
VOICE="${1:?Give the folder that holds en_US-ljspeech-medium.onnx}/en_US-ljspeech-medium.onnx"
say() {
  local raw; raw=$(mktemp).wav
  echo "$2" | piper -m "$VOICE" -f "$raw" --sentence-silence 0.35 --length-scale 1.05
  ffmpeg -v error -y -i "$raw" -ar 16000 -ac 1 -c:a pcm_s16le -af "loudnorm=I=-20:TP=-3" -map_metadata -1 -fflags +bitexact "sounds/$1.wav"
  rm "$raw"
}
say hello "Hi! I'm the test friend from We Should Catch Up. Your call is working. Say something after the beep, and I'll play it back to you."
say again "That was you. Say something else after the beep, or hang up whenever you like."
say coming_back "That was you. Hang up whenever you like. About a minute later, I'll be around, and you'll get a notification, just like you would from a real friend."
say heard_nothing "I didn't hear anything. Check that you're not muted, and try again after the beep."
say bye "That's all from me. Bye!"
