# Models

## Finding people and vehicles: `model.json`

COCO-SSD `lite_mobilenet_v2` from [tensorflow/tfjs-models](https://github.com/tensorflow/tfjs-models/tree/master/coco-ssd)
(Apache License 2.0).

Modified: weights converted from 32-bit to 16-bit floats and split into 1 MB files, which
halves the download (18 MB to 9 MB).

## Recognizing officers: `mobileclip/`

**Noncommercial research use only.** Apple Machine Learning Research Model is licensed under
the Apple Machine Learning Research Model License Agreement. The full terms are in
[`mobileclip/LICENSE_MODELS`](mobileclip/LICENSE_MODELS). If this project ever becomes a
product or earns money, this model has to be replaced first.

`vision_model_fp16.onnx` is the image half of [MobileCLIP-S0](https://github.com/apple/ml-mobileclip).

Modified: converted to ONNX with 16-bit floats by
[Xenova/mobileclip_s0](https://huggingface.co/Xenova/mobileclip_s0) (revision `757d59c`).

## Officer or pedestrian: `officer-head.json`

A layer of 512 weights trained on top of MobileCLIP's output, so it is a Model Derivative
under the same terms. Trained on 532 people cropped from 89 of the project's photos and a set
of public photos, plus a shifted, blurred and re-lit copy of each. No photos are stored here.

Results on photos held out of training (5-fold), one look per person:

| | Project photos | Public photos |
|---|---|---|
| Officers in dark uniforms | 100 of 104 | 31 of 32 |
| Hi-vis, white and light blue uniforms | 10 of 10 | 5 of 5 |
| Regular people wrongly flagged | 2 of 56 | 2 of 325 |

If MobileCLIP is swapped for another model, this layer must be retrained.
