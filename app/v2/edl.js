// Radius is in drawing-buffer pixels.
export const EDL_RADIUS = 1.0;
export const EDL_STRENGTH = 12.0;

const vertexShader = `
varying vec2 vUv;
void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const fragmentShader = `
uniform sampler2D colorBuffer;
uniform sampler2D depthBuffer;
uniform vec2 pixelSize;
uniform float nearPlane;
uniform float farPlane;
uniform float radius;
uniform float strength;
varying vec2 vUv;

float linearDepth(float depth) {
    return nearPlane / (1.0 - depth + depth * nearPlane / farPlane);
}

void main() {
    vec4 color = texture2D(colorBuffer, vUv);
    float depth = texture2D(depthBuffer, vUv).r;
    if (depth < 1.0) {
        float distance = linearDepth(depth);
        float response = 0.0;
        for (int i = 0; i < 8; i++) {
            float angle = float(i) * 0.7853981634;
            vec2 offset = vec2(cos(angle), sin(angle)) * pixelSize * radius;
            float neighbor = texture2D(depthBuffer, vUv + offset).r;
            if (neighbor < depth) {
                response += (distance - linearDepth(neighbor)) / distance;
            }
        }
        color.rgb *= exp(-strength * response / 8.0);
    }
    gl_FragColor = color;
}
`;

export function createEdl(renderer) {
    const size = new THREE.Vector2();
    let supported = renderer.capabilities.isWebGL2 || renderer.extensions.has('WEBGL_depth_texture');
    let target, pass, passCamera, uniforms;

    function prepare(width, height) {
        if (target?.width === width && target.height === height) return;
        target?.dispose();
        target = new THREE.WebGLRenderTarget(width, height, {
            minFilter: THREE.NearestFilter,
            magFilter: THREE.NearestFilter,
            depthTexture: new THREE.DepthTexture(width, height, THREE.UnsignedIntType),
        });
        if (!pass) {
            uniforms = {
                colorBuffer: { value: null }, depthBuffer: { value: null },
                pixelSize: { value: new THREE.Vector2() },
                nearPlane: { value: 0 }, farPlane: { value: 0 },
                radius: { value: EDL_RADIUS }, strength: { value: EDL_STRENGTH },
            };
            const material = new THREE.ShaderMaterial({
                uniforms, vertexShader, fragmentShader, depthTest: false, depthWrite: false,
                blending: THREE.NoBlending, toneMapped: false,
            });
            const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
            quad.frustumCulled = false;
            pass = new THREE.Scene();
            pass.add(quad);
            passCamera = new THREE.Camera();
        }
        uniforms.colorBuffer.value = target.texture;
        uniforms.depthBuffer.value = target.depthTexture;
        uniforms.pixelSize.value.set(1 / width, 1 / height);

        const context = renderer.getContext();
        renderer.setRenderTarget(target);
        if (context.checkFramebufferStatus(context.FRAMEBUFFER) !== context.FRAMEBUFFER_COMPLETE) {
            throw new Error('EDL framebuffer is incomplete');
        }
    }

    return {
        render(scene, camera, enabled) {
            if (enabled && supported) {
                const { x: width, y: height } = renderer.getDrawingBufferSize(size);
                if (width > 0 && height > 0) {
                    const previousTarget = renderer.getRenderTarget();
                    const previousAlpha = renderer.getClearAlpha();
                    try {
                        prepare(width, height);
                        uniforms.nearPlane.value = camera.near;
                        uniforms.farPlane.value = camera.far;
                        renderer.setRenderTarget(target);
                        renderer.setClearAlpha(0);
                        renderer.render(scene, camera);
                        renderer.setRenderTarget(previousTarget);
                        renderer.setClearAlpha(previousAlpha);
                        renderer.render(pass, passCamera);
                        return;
                    } catch (error) {
                        supported = false;
                        console.warn('EDL を無効にしました。', error);
                    } finally {
                        renderer.setRenderTarget(previousTarget);
                        renderer.setClearAlpha(previousAlpha);
                        if (!supported) {
                            target?.dispose();
                            const quad = pass?.children[0];
                            quad?.geometry.dispose();
                            quad?.material.dispose();
                        }
                    }
                }
            }
            renderer.render(scene, camera);
        },
    };
}
