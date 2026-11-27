FROM condaforge/miniforge3:latest@sha256:0a788afa8b54165d855d08552ce6d86e1e2553be2a9a18d542c69cfb02a6deaa AS build

RUN conda install --yes --name base --override-channels --channel conda-forge \
        libe57format=3.4.1 cxx-compiler \
    && conda clean --all --yes
COPY docker/e57/e57norm.cpp /tmp/e57norm.cpp
RUN . /opt/conda/etc/profile.d/conda.sh \
    && conda activate base \
    && "/opt/conda/bin/$(uname -m)-conda-linux-gnu-c++" -O2 -std=c++17 -I/opt/conda/include /tmp/e57norm.cpp \
        -L/opt/conda/lib -lE57Format -Wl,-rpath,/opt/conda/lib -o /tmp/e57norm

FROM condaforge/miniforge3:latest@sha256:0a788afa8b54165d855d08552ce6d86e1e2553be2a9a18d542c69cfb02a6deaa

RUN conda install --yes --name base --override-channels --channel conda-forge \
        libe57format=3.4.1 \
    && conda clean --all --yes
COPY --from=build /tmp/e57norm /opt/conda/bin/e57norm

COPY docker/licenses/ /usr/share/licenses/genba/

ENTRYPOINT []
CMD ["e57norm"]
