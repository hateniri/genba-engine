FROM condaforge/miniforge3:latest@sha256:0a788afa8b54165d855d08552ce6d86e1e2553be2a9a18d542c69cfb02a6deaa

# libpdal-core provides the pdal CLI used for PLY preprocessing and COPC verification.
RUN conda install --yes --name base --override-channels --channel conda-forge \
        untwine=1.5.1 libpdal-core=2.10.2 \
    && conda clean --all --yes

COPY docker/licenses/ /usr/share/licenses/genba/

ENTRYPOINT []
CMD ["untwine", "--help"]
