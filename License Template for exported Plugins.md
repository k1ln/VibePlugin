# License Template — exported VibePlugin product
### Engine: MIT · Creation (WASM, GUI, presets, …): commercial

> **How to use this template.** You exported a plugin from VibePlugin and want to
> sell it. Copy this file, replace every `[PLACEHOLDER]`, delete this box and the
> checklist at the end, and ship the result as `LICENSE.txt` inside your product
> (and with your installer / download page). The template is a starting point,
> **not legal advice** — have a lawyer review it before you sell at scale.

---

# [PRODUCT NAME] — License Agreement

Version [LICENSE VERSION] · [DATE]

**Licensor of the Creation:** [YOUR NAME OR COMPANY], [ADDRESS], [CONTACT E-MAIL]
(“**Licensor**”)

**You:** the person or company that installs or uses [PRODUCT NAME]
(“**Licensee**”).

[PRODUCT NAME] is made of two separate parts that are licensed differently.
Section 2 covers the Engine (open source). Section 3 covers the Creation
(commercial).

---

## 1. Definitions

- **Product** — the installable plugin bundle “[PRODUCT NAME]” (e.g.
  `[PRODUCT NAME].vst3`) as delivered by the Licensor.
- **Engine** — everything in the Product that comes from VibePlugin and its
  libraries: the plugin host code, audio/MIDI plumbing, the WebAssembly runtime,
  the WebView shell that displays the GUI, the VibePlugin binary as copied by
  “Export plugin…”, and the libraries compiled into it (wasmtime and any others
  listed in `NOTICE.txt`).
- **Creation** — the Licensor’s own work that the Engine loads at run time,
  contained in `Contents/Resources/baked.vstai` and any files beside it:
  - the compiled DSP module (WebAssembly),
  - the graphical user interface (HTML, CSS, JavaScript, images, fonts),
  - parameter metadata, presets, factory sounds, wavetables and samples,
  - the product name, artwork, manual and branding.

## 2. The Engine — MIT license

2.1 The Engine is free software under the **MIT license**:

> Copyright (c) 2026 Kilian Hertel
>
> [PASTE THE REST OF THE VIBEPLUGIN LICENSE FILE HERE]

2.2 **Libraries inside the Engine** keep their own licenses, listed in
`NOTICE.txt`:

| Component | License |
|---|---|
| VibePlugin | MIT |
| Klanghafen | MIT |
| wasmtime | Apache-2.0 WITH LLVM-exception |
| [OTHER COMPONENTS FROM NOTICE.txt] | [LICENSE] |

## 3. The Creation — Commercial License

3.1 **Ownership.** The Creation is protected by copyright and other laws. The
Licensor (or its licensors) owns it. It is **not** licensed under the MIT license and
is **not** open source. All rights not expressly granted are reserved.

3.2 **Grant.** Subject to this Agreement and payment of the license fee
[PRICE / “has been paid”], the Licensor grants you a non-exclusive,
non-transferable (except as in 3.5), worldwide license to install and use the
Creation, loaded by the Engine, on up to [NUMBER] computers that you own or
control, for your own [PERSONAL / COMMERCIAL] music and audio production,
including commercial releases of music made with it.

3.3 **Restrictions.** Unless the law gives you the right regardless, you may not:

- copy, distribute, sell, rent, lease, sublicense or share the Creation, in whole
  or in part, on its own or inside another product, sample pack or plugin;
- extract, decompile, disassemble or reverse engineer the Creation (the WASM
  module, GUI or presets) or remove it from the Product;
- remove or alter copyright, license or branding notices in the Creation;
- circumvent [LICENSE KEY / ACTIVATION / COPY PROTECTION, IF ANY];
- use the Creation to train a machine-learning model or to build a competing
  product.

3.4 **Third-party content in the Creation.** [LIST ANY SAMPLES, WAVETABLES,
FONTS OR CODE FROM THIRD PARTIES AND THEIR LICENSES, OR WRITE “None.”]

3.5 **Transfer.** [YOU MAY TRANSFER YOUR LICENSE ONCE TO ANOTHER PERSON IF YOU
DELETE ALL COPIES AND NOTIFY THE LICENSOR. / THE LICENSE IS NOT TRANSFERABLE.]

3.6 **Updates and support.** [UPDATES AND SUPPORT ARE / ARE NOT INCLUDED, FOR
[PERIOD].]

3.7 **Term.** The license lasts [PERPETUALLY / FOR [TERM]] and ends
automatically if you breach Section 3. It ends only your rights in the Creation;
your rights in the Engine under Section 2 are unaffected.

## 4. How the two parts relate

The Creation is data and a compiled module that the Engine loads and runs. No
term of Section 3 applies to the Engine.

## 5. Warranty and liability

5.1 The **Engine** is provided “as is”, **without any warranty**, as stated in
the MIT license.

5.2 The **Creation** is provided [“as is” / WITH THE WARRANTY OF [PERIOD] THAT IT
WILL SUBSTANTIALLY WORK AS DESCRIBED IN THE MANUAL]. To the maximum extent
permitted by law the Licensor excludes all other warranties and is not liable
for indirect or consequential loss, lost data, lost profit or damage to
equipment or recordings, and its total liability is limited to the license fee
you paid. Nothing in this Agreement excludes liability that cannot be excluded
by law (for example for intent, gross negligence or injury to life, body or
health).

## 6. General

6.1 **Privacy.** [THE PRODUCT DOES NOT / DOES COLLECT [DATA] — STATE IT HERE.]

6.2 **Entire agreement.** This Agreement and `NOTICE.txt`
are the whole agreement about the Product. Changes must be in writing.

6.3 **Severability.** If a provision is invalid, the rest stays in force.

6.4 **Governing law and venue.** [COUNTRY / STATE] law applies, excluding its
conflict-of-law rules and the UN Sales Convention. [COURT / CITY] has
jurisdiction, subject to mandatory consumer-protection rules.

---

## Files to ship with the Product

```
[PRODUCT NAME].vst3/Contents/Resources/
    LICENSE.txt            ← this Agreement, filled in
    NOTICE.txt             ← VibePlugin's and the libraries' license texts
```

Adding files to a signed plugin breaks its signature on macOS: sign it again.

---

## Checklist for the exporter *(delete before shipping)*

1. **Notices.** MIT and the libraries' licenses ask that their texts go with the
   product.
2. **Third-party assets.** Samples, wavetables (for example the BVKER wavetables
   used by some VibePlugin examples), fonts and code inside the Creation need
   licenses that allow commercial redistribution. Fill in §3.4 honestly.
3. **AI-generated content.** Check the terms of the AI provider you used and your
   local law on copyright in machine-generated code/audio before you claim
   exclusive ownership in §3.1.
4. **Trademarks.** Do not use the “VibePlugin” name or logo as the name of your
   Product unless the VibePlugin author permits it. Describe the Product as
   “made with VibePlugin” if you like.
