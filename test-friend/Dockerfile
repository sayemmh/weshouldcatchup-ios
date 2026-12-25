FROM python:3.13-slim-bookworm

# Agora's voice kit. Its own installer downloads the native part without checking who sent it, so
# both parts are fetched and checked here instead. The version file stops it downloading again.
ENV KIT_VERSION=2.4.12 \
    KIT_SHA=5a0cfaf42b7eac6cb44aa42e157b0bda3615d85ed2a9734447b657fdb0d68762 \
    NATIVE_URL=https://download.agora.io/sdk/release/agora_rtc_sdk.v4.4.33.5_29326_SERVER_20261221_1056_ubuntu14_04_5_1443890_external-20260824_1848-3a.zip \
    NATIVE_SHA=fcced3d933145f97cf3d94ecbfe9a7569b8bb34622c32b4cf01450271fdd5af1
WORKDIR /kit
RUN python - <<'PY'
import hashlib, io, os, tarfile, urllib.request, zipfile

def fetch(url, sha):
    data = urllib.request.urlopen(url, timeout=120).read()
    assert hashlib.sha256(data).hexdigest() == sha, f"{url} is not the file we expect"
    return io.BytesIO(data)

name = f"agora_python_server_sdk-{os.environ['KIT_VERSION']}"
source = f"https://files.pythonhosted.org/packages/source/a/agora-python-server-sdk/{name}.tar.gz"
with tarfile.open(fileobj=fetch(source, os.environ["KIT_SHA"])) as tar:
    tar.extractall("/tmp/kit", filter="data")
os.rename(f"/tmp/kit/{name}/agora", "/kit/agora")
with zipfile.ZipFile(fetch(os.environ["NATIVE_URL"], os.environ["NATIVE_SHA"])) as native:
    native.extractall("/kit/agora")
with open("/kit/agora/version.txt", "w") as file:
    file.write(os.environ["NATIVE_URL"])
PY

ENV PYTHONPATH=/kit PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 LD_LIBRARY_PATH=/kit/agora/agora_sdk
WORKDIR /app
COPY *.py ./
COPY sounds sounds
# The build fails here if the phrases are missing, the logic is wrong or Agora's engine won't start.
# It ends without tidying up, as main.py does: Agora's engine sometimes crashes then.
RUN python -m unittest && \
    python -c "import os, voice; voice.Voice('0' * 32, '/tmp'); print('Agora starts', flush=True); os._exit(0)"
USER nobody
CMD ["python", "main.py"]
