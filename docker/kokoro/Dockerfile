FROM python:3.12-slim-bookworm
WORKDIR /voice
ENV OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 PYTHONUNBUFFERED=1
RUN pip install --no-cache-dir kokoro-onnx==0.7.0
RUN python -c "from urllib.request import urlretrieve; base='https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/'; urlretrieve(base+'kokoro-v1.0.int8.onnx','model.onnx'); urlretrieve(base+'voices-v1.0.bin','voices.bin')" \
    && echo '6e742170d309016e5891a994e1ce1559c702a2ccd0075e67ef7157974f6406cb  model.onnx' | sha256sum -c - \
    && echo 'bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d  voices.bin' | sha256sum -c -
COPY service.py .
USER 65534
CMD ["python", "service.py"]
