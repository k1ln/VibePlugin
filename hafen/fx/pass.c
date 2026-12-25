// A new VibePlugin FX lets the sound through until it has code of its own.
#include "hafen_dsp.h"
static float in[2][HAFEN_MAX_FRAMES], side[2][HAFEN_MAX_FRAMES], out[2][HAFEN_MAX_FRAMES];
void hafen_prepare(float rate) { (void) rate; }
float* hafen_input(int bus, int channel) { return bus ? side[channel] : in[channel]; }
float* hafen_output(int bus, int channel) { (void) bus; return out[channel]; }
void hafen_set_param(int id, float value) { (void) id; (void) value; }
void hafen_process(int frames)
{
    for (int c = 0; c < 2; ++c)
        for (int i = 0; i < frames; ++i)
            out[c][i] = in[c][i];
}
