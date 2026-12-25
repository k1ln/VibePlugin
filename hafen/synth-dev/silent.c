// A new VibePlugin Synth is silent until it has code of its own.
#include "hafen_dsp.h"
static float out[2][HAFEN_MAX_FRAMES];
void hafen_prepare(float rate) { (void) rate; }
float* hafen_output(int bus, int channel) { (void) bus; return out[channel]; }
void hafen_set_param(int id, float value) { (void) id; (void) value; }
void hafen_process(int frames) { (void) frames; }
