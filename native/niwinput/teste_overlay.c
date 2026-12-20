// "Jogo" de teste do overlay: pinta a tela de azul por alguns segundos em Direct3D 11 ou 12.
// Uso: teste_overlay.exe 11|12 [segundos]  (abrir pelo niwinput-iniciar com NIWINPUT_FPS=1 e NIWINPUT_OVERLAY_FOTO)
#define WIN32_LEAN_AND_MEAN
#define COBJMACROS
#include <windows.h>
#include <d3d11.h>
#include <d3d12.h>
#include <dxgi1_4.h>
#include <d3d9.h>
#include <GL/gl.h>
#ifdef COM_VULKAN
#define VK_USE_PLATFORM_WIN32_KHR
#include <vulkan/vulkan.h>
#endif
#define DIRECTINPUT_VERSION 0x0800
#include <dinput.h>
#include <xinput.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

// teclas e cliques que chegam à janela do "jogo" (com o menu do overlay aberto, só os de soltar)
static volatile LONG g_aperta, g_solta;
static LRESULT CALLBACK wndTeste(HWND w, UINT m, WPARAM wp, LPARAM lp) {
    if (m == WM_KEYDOWN || m == WM_LBUTTONDOWN || m == WM_MOUSEMOVE || m == WM_CHAR) InterlockedIncrement(&g_aperta);
    if (m == WM_KEYUP || m == WM_LBUTTONUP) InterlockedIncrement(&g_solta);
    return DefWindowProcW(w, m, wp, lp);
}

static HWND janela(int foraDaTela) {
    WNDCLASSW wc; memset(&wc, 0, sizeof wc);
    wc.lpfnWndProc = wndTeste; wc.hInstance = GetModuleHandleW(NULL); wc.lpszClassName = L"TesteOverlay";
    RegisterClassW(&wc);
    HWND w = CreateWindowExW(0, L"TesteOverlay", L"Teste do overlay", WS_OVERLAPPEDWINDOW, 0, 0, 1280, 720, NULL, NULL, wc.hInstance, NULL);
    // OpenGL minimizado não tem imagem para ler: abre fora da tela, sem tirar o foco de ninguém
    if (foraDaTela) { SetWindowPos(w, NULL, -4000, -4000, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE); ShowWindow(w, SW_SHOWNOACTIVATE); }
    else ShowWindow(w, SW_SHOWMINNOACTIVE);
    return w;
}

static void bombeia(void) { MSG m; while (PeekMessageW(&m, NULL, 0, 0, PM_REMOVE)) { TranslateMessage(&m); DispatchMessageW(&m); } }

// NIWGL_TESTE_ENTRADA=1: com o menu do overlay aberto, confere se o jogo deixa de receber a entrada
static void *g_dinput;
static void preparaDInput(void) {
    typedef HRESULT(WINAPI *PCria)(HINSTANCE, DWORD, REFIID, LPVOID *, LPUNKNOWN);
    HMODULE m = LoadLibraryW(L"dinput8.dll");
    PCria cria = m ? (PCria)GetProcAddress(m, "DirectInput8Create") : NULL;
    IDirectInput8W *di = NULL;
    if (cria && SUCCEEDED(cria(GetModuleHandleW(NULL), DIRECTINPUT_VERSION, &IID_IDirectInput8W, (void **)&di, NULL)))
        di->lpVtbl->CreateDevice(di, &GUID_SysKeyboard, (IDirectInputDevice8W **)&g_dinput, NULL);
}
static const char *dono(void *f) {
    static char nomes[8][MAX_PATH]; static int k; char *n = nomes[k++ & 7];
    HMODULE m = NULL; n[0] = 0;
    // função ligada sem dllimport: o endereço é um salto "jmp [IAT]" no próprio exe; segue o salto
    if (f && ((BYTE *)f)[0] == 0xFF && ((BYTE *)f)[1] == 0x25) {
#ifdef _WIN64
        f = *(void **)((BYTE *)f + 6 + *(INT32 *)((BYTE *)f + 2));
#else
        f = **(void ***)((BYTE *)f + 2);
#endif
    }
    if (f && GetModuleHandleExA(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT, (LPCSTR)f, &m)) GetModuleFileNameA(m, n, MAX_PATH);
    char *b = strrchr(n, '\\'); return b ? b + 1 : n;
}
static void confereEntrada(HWND w) {
    struct { const char *n; void *f; } fs[] = {
        { "GetAsyncKeyState", (void *)GetAsyncKeyState }, { "GetKeyState", (void *)GetKeyState }, { "GetKeyboardState", (void *)GetKeyboardState },
        { "GetCursorPos", (void *)GetCursorPos }, { "SetCursorPos", (void *)SetCursorPos }, { "ClipCursor", (void *)ClipCursor }, { "SetCursor", (void *)SetCursor },
        { "PeekMessageW", (void *)PeekMessageW }, { "GetRawInputData", (void *)GetRawInputData }, { "GetRawInputBuffer", (void *)GetRawInputBuffer },
        { "XInputGetState", (void *)XInputGetState },
    };
    for (int i = 0; i < (int)(sizeof fs / sizeof fs[0]); i++) printf("importa %s=%s\n", fs[i].n, dono(fs[i].f));
    printf("procura GetAsyncKeyState=%s\n", dono((void *)GetProcAddress(GetModuleHandleW(L"user32.dll"), "GetAsyncKeyState")));
    if (g_dinput) printf("dinput GetDeviceState=%s GetDeviceData=%s\n", dono((*(void ***)g_dinput)[9]), dono((*(void ***)g_dinput)[10]));
    // mensagens: apertar não chega, soltar chega
    g_aperta = g_solta = 0;
    PostMessageW(w, WM_KEYDOWN, 'W', 0x00110001); PostMessageW(w, WM_CHAR, 'w', 0x00110001); PostMessageW(w, WM_KEYUP, 'W', 0xC0110001);
    PostMessageW(w, WM_LBUTTONDOWN, MK_LBUTTON, MAKELPARAM(10, 10)); PostMessageW(w, WM_LBUTTONUP, 0, MAKELPARAM(10, 10));
    MSG m; while (PeekMessageW(&m, NULL, 0, 0, PM_REMOVE)) { TranslateMessage(&m); DispatchMessageW(&m); }
    printf("mensagens aperta=%ld solta=%ld\n", g_aperta, g_solta);
    // o cursor do jogo continua escondido mesmo se o jogo trocar
    SetCursor(LoadCursorW(NULL, (LPCWSTR)IDC_ARROW));
    printf("cursor escondido=%d\n", GetCursor() == NULL);
    fflush(stdout);
}

static int d3d11(HWND w, DWORD ate) {
    DXGI_SWAP_CHAIN_DESC sd; memset(&sd, 0, sizeof sd);
    sd.BufferCount = 2; sd.BufferDesc.Width = 1280; sd.BufferDesc.Height = 720; sd.BufferDesc.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
    sd.BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT; sd.OutputWindow = w; sd.SampleDesc.Count = 1; sd.Windowed = TRUE; sd.SwapEffect = DXGI_SWAP_EFFECT_FLIP_DISCARD;
    IDXGISwapChain *sc; ID3D11Device *dev; ID3D11DeviceContext *ctx;
    if (FAILED(D3D11CreateDeviceAndSwapChain(NULL, D3D_DRIVER_TYPE_HARDWARE, NULL, 0, NULL, 0, D3D11_SDK_VERSION, &sd, &sc, &dev, NULL, &ctx))) return 1;
    int n = 0;
    while (GetTickCount() < ate) {
        bombeia();
        ID3D11Texture2D *bb; ID3D11RenderTargetView *rtv;
        IDXGISwapChain_GetBuffer(sc, 0, &IID_ID3D11Texture2D, (void **)&bb);
        ID3D11Device_CreateRenderTargetView(dev, (ID3D11Resource *)bb, NULL, &rtv);
        float cor[4] = { 0.1f, 0.3f, 0.8f, 1 };
        ID3D11DeviceContext_ClearRenderTargetView(ctx, rtv, cor);
        // o overlay não pode mexer no estado do jogo: a área de desenho tem que continuar a mesma depois do Present
        // (o alvo de desenho não serve de prova: no modo flip o próprio Windows o solta no Present)
        D3D11_VIEWPORT vp = { 17, 23, 640, 360, 0, 1 }, depois; UINT nvp = 1;
        ID3D11DeviceContext_RSSetViewports(ctx, 1, &vp);
        IDXGISwapChain_Present(sc, 1, 0);
        ID3D11DeviceContext_RSGetViewports(ctx, &nvp, &depois);
        if (nvp != 1 || depois.TopLeftX != 17 || depois.Width != 640) { printf("ERRO: o estado do jogo mudou depois do Present\n"); return 2; }
        ID3D11RenderTargetView_Release(rtv); ID3D11Texture2D_Release(bb);
        n++;
        if (n == 90 && getenv("NIWGL_TESTE_ENTRADA")) confereEntrada(w);
    }
    printf("d3d11 quadros=%d\n", n);
    return 0;
}

static int d3d12(HWND w, DWORD ate) {
    ID3D12Device *dev; ID3D12CommandQueue *fila; IDXGIFactory4 *f; IDXGISwapChain1 *sc1; IDXGISwapChain3 *sc;
    ID3D12DescriptorHeap *heap; ID3D12CommandAllocator *aloc; ID3D12GraphicsCommandList *lista; ID3D12Fence *cerca;
    if (FAILED(D3D12CreateDevice(NULL, D3D_FEATURE_LEVEL_11_0, &IID_ID3D12Device, (void **)&dev))) return 1;
    D3D12_COMMAND_QUEUE_DESC qd; memset(&qd, 0, sizeof qd);
    ID3D12Device_CreateCommandQueue(dev, &qd, &IID_ID3D12CommandQueue, (void **)&fila);
    CreateDXGIFactory1(&IID_IDXGIFactory4, (void **)&f);
    DXGI_SWAP_CHAIN_DESC1 sd; memset(&sd, 0, sizeof sd);
    sd.Width = 1280; sd.Height = 720; sd.Format = DXGI_FORMAT_R8G8B8A8_UNORM; sd.SampleDesc.Count = 1;
    sd.BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT; sd.BufferCount = 3; sd.SwapEffect = DXGI_SWAP_EFFECT_FLIP_DISCARD;
    if (FAILED(IDXGIFactory4_CreateSwapChainForHwnd(f, (IUnknown *)fila, w, &sd, NULL, NULL, &sc1))) return 3;
    IDXGISwapChain1_QueryInterface(sc1, &IID_IDXGISwapChain3, (void **)&sc);
    D3D12_DESCRIPTOR_HEAP_DESC hd = { D3D12_DESCRIPTOR_HEAP_TYPE_RTV, 3, 0, 0 };
    ID3D12Device_CreateDescriptorHeap(dev, &hd, &IID_ID3D12DescriptorHeap, (void **)&heap);
    UINT passo = ID3D12Device_GetDescriptorHandleIncrementSize(dev, D3D12_DESCRIPTOR_HEAP_TYPE_RTV);
    D3D12_CPU_DESCRIPTOR_HANDLE h0; ID3D12DescriptorHeap_GetCPUDescriptorHandleForHeapStart(heap, &h0);
    ID3D12Resource *bufs[3];
    for (UINT i = 0; i < 3; i++) {
        IDXGISwapChain3_GetBuffer(sc, i, &IID_ID3D12Resource, (void **)&bufs[i]);
        D3D12_CPU_DESCRIPTOR_HANDLE h = { h0.ptr + i * passo };
        ID3D12Device_CreateRenderTargetView(dev, bufs[i], NULL, h);
    }
    ID3D12Device_CreateCommandAllocator(dev, D3D12_COMMAND_LIST_TYPE_DIRECT, &IID_ID3D12CommandAllocator, (void **)&aloc);
    ID3D12Device_CreateCommandList(dev, 0, D3D12_COMMAND_LIST_TYPE_DIRECT, aloc, NULL, &IID_ID3D12GraphicsCommandList, (void **)&lista);
    ID3D12GraphicsCommandList_Close(lista);
    ID3D12Device_CreateFence(dev, 0, D3D12_FENCE_FLAG_NONE, &IID_ID3D12Fence, (void **)&cerca);
    HANDLE ev = CreateEventW(NULL, FALSE, FALSE, NULL);
    UINT64 valor = 0; int n = 0;
    while (GetTickCount() < ate) {
        bombeia();
        UINT i = IDXGISwapChain3_GetCurrentBackBufferIndex(sc);
        ID3D12CommandAllocator_Reset(aloc);
        ID3D12GraphicsCommandList_Reset(lista, aloc, NULL);
        D3D12_RESOURCE_BARRIER b; memset(&b, 0, sizeof b);
        b.Type = D3D12_RESOURCE_BARRIER_TYPE_TRANSITION; b.Transition.pResource = bufs[i];
        b.Transition.Subresource = D3D12_RESOURCE_BARRIER_ALL_SUBRESOURCES;
        b.Transition.StateBefore = D3D12_RESOURCE_STATE_PRESENT; b.Transition.StateAfter = D3D12_RESOURCE_STATE_RENDER_TARGET;
        ID3D12GraphicsCommandList_ResourceBarrier(lista, 1, &b);
        D3D12_CPU_DESCRIPTOR_HANDLE h = { h0.ptr + i * passo };
        float cor[4] = { 0.1f, 0.3f, 0.8f, 1 };
        ID3D12GraphicsCommandList_ClearRenderTargetView(lista, h, cor, 0, NULL);
        b.Transition.StateBefore = D3D12_RESOURCE_STATE_RENDER_TARGET; b.Transition.StateAfter = D3D12_RESOURCE_STATE_PRESENT;
        ID3D12GraphicsCommandList_ResourceBarrier(lista, 1, &b);
        ID3D12GraphicsCommandList_Close(lista);
        ID3D12CommandList *ls[1] = { (ID3D12CommandList *)lista };
        ID3D12CommandQueue_ExecuteCommandLists(fila, 1, ls);
        IDXGISwapChain3_Present(sc, 1, 0);
        ID3D12CommandQueue_Signal(fila, cerca, ++valor);
        if (ID3D12Fence_GetCompletedValue(cerca) < valor) { ID3D12Fence_SetEventOnCompletion(cerca, valor, ev); WaitForSingleObject(ev, 2000); }
        n++;
    }
    printf("d3d12 quadros=%d\n", n);
    return 0;
}

static int d3d9(HWND w, DWORD ate) {
    IDirect3D9 *d = Direct3DCreate9(D3D_SDK_VERSION);
    D3DPRESENT_PARAMETERS pp; memset(&pp, 0, sizeof pp);
    pp.Windowed = TRUE; pp.SwapEffect = D3DSWAPEFFECT_DISCARD; pp.BackBufferFormat = D3DFMT_X8R8G8B8; pp.BackBufferWidth = 1280; pp.BackBufferHeight = 720; pp.hDeviceWindow = w;
    IDirect3DDevice9 *dev;
    if (!d || FAILED(IDirect3D9_CreateDevice(d, D3DADAPTER_DEFAULT, D3DDEVTYPE_HAL, w, D3DCREATE_HARDWARE_VERTEXPROCESSING, &pp, &dev))) return 1;
    int n = 0;
    while (GetTickCount() < ate) {
        bombeia();
        IDirect3DDevice9_Clear(dev, 0, NULL, D3DCLEAR_TARGET, D3DCOLOR_XRGB(26, 77, 204), 1, 0);
        // estado do jogo que o overlay não pode mudar
        IDirect3DDevice9_SetRenderState(dev, D3DRS_CULLMODE, D3DCULL_CW);
        IDirect3DDevice9_BeginScene(dev); IDirect3DDevice9_EndScene(dev);
        IDirect3DDevice9_Present(dev, NULL, NULL, NULL, NULL);
        DWORD cull = 0; IDirect3DDevice9_GetRenderState(dev, D3DRS_CULLMODE, &cull);
        if (cull != D3DCULL_CW) { printf("ERRO: o estado do jogo mudou depois do Present\n"); return 2; }
        n++;
    }
    printf("d3d9 quadros=%d vtable=%p Present=%p\n", n, *(void **)dev, (*(void ***)dev)[17]);
    return 0;
}

static int opengl(HWND w, DWORD ate) {
    HDC dc = GetDC(w);
    PIXELFORMATDESCRIPTOR pfd; memset(&pfd, 0, sizeof pfd);
    pfd.nSize = sizeof pfd; pfd.nVersion = 1; pfd.dwFlags = PFD_DRAW_TO_WINDOW | PFD_SUPPORT_OPENGL | PFD_DOUBLEBUFFER;
    pfd.iPixelType = PFD_TYPE_RGBA; pfd.cColorBits = 32; pfd.cAlphaBits = 8;
    SetPixelFormat(dc, ChoosePixelFormat(dc, &pfd), &pfd);
    HGLRC ctx = wglCreateContext(dc);
    if (!ctx || !wglMakeCurrent(dc, ctx)) return 1;
    int n = 0;
    while (GetTickCount() < ate) {
        bombeia();
        glViewport(0, 0, 1280, 720);
        glClearColor(0.1f, 0.3f, 0.8f, 1); glClear(GL_COLOR_BUFFER_BIT);
        glEnable(GL_CULL_FACE); // estado do jogo que o overlay não pode mudar
        SwapBuffers(dc);
        if (!glIsEnabled(GL_CULL_FACE) || glIsEnabled(GL_BLEND)) { printf("ERRO: o estado do jogo mudou depois do SwapBuffers\n"); return 2; }
        n++;
    }
    printf("opengl quadros=%d\n", n);
    return 0;
}

#ifdef COM_VULKAN
// Vulkan: limpa a imagem de azul e apresenta (a camada do overlay, se ativa, desenha por cima)
static int vulkan(HWND w, DWORD ate) {
    const char *extI[] = { VK_KHR_SURFACE_EXTENSION_NAME, VK_KHR_WIN32_SURFACE_EXTENSION_NAME };
    VkApplicationInfo app = { VK_STRUCTURE_TYPE_APPLICATION_INFO }; app.apiVersion = VK_API_VERSION_1_1;
    VkInstanceCreateInfo ii = { VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO }; ii.pApplicationInfo = &app; ii.enabledExtensionCount = 2; ii.ppEnabledExtensionNames = extI;
    VkInstance inst; if (vkCreateInstance(&ii, NULL, &inst) != VK_SUCCESS) return 1;
    VkWin32SurfaceCreateInfoKHR si = { VK_STRUCTURE_TYPE_WIN32_SURFACE_CREATE_INFO_KHR }; si.hinstance = GetModuleHandleW(NULL); si.hwnd = w;
    VkSurfaceKHR sup; if (vkCreateWin32SurfaceKHR(inst, &si, NULL, &sup) != VK_SUCCESS) return 3;
    uint32_t nf = 4; VkPhysicalDevice fis[4]; vkEnumeratePhysicalDevices(inst, &nf, fis);
    VkPhysicalDevice f = fis[0]; uint32_t fam = 0, nq = 16; VkQueueFamilyProperties qp[16];
    vkGetPhysicalDeviceQueueFamilyProperties(f, &nq, qp);
    for (uint32_t i = 0; i < nq; i++) { VkBool32 ok = 0; vkGetPhysicalDeviceSurfaceSupportKHR(f, i, sup, &ok); if (ok && (qp[i].queueFlags & VK_QUEUE_GRAPHICS_BIT)) { fam = i; break; } }
    float pri = 1; VkDeviceQueueCreateInfo qi = { VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO }; qi.queueFamilyIndex = fam; qi.queueCount = 1; qi.pQueuePriorities = &pri;
    const char *extD[] = { VK_KHR_SWAPCHAIN_EXTENSION_NAME };
    VkDeviceCreateInfo di = { VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO }; di.queueCreateInfoCount = 1; di.pQueueCreateInfos = &qi; di.enabledExtensionCount = 1; di.ppEnabledExtensionNames = extD;
    VkDevice dev; if (vkCreateDevice(f, &di, NULL, &dev) != VK_SUCCESS) return 4;
    VkQueue q; vkGetDeviceQueue(dev, fam, 0, &q);
    VkSurfaceCapabilitiesKHR cap; vkGetPhysicalDeviceSurfaceCapabilitiesKHR(f, sup, &cap);
    VkSwapchainCreateInfoKHR sc = { VK_STRUCTURE_TYPE_SWAPCHAIN_CREATE_INFO_KHR };
    sc.surface = sup; sc.minImageCount = cap.minImageCount + 1; sc.imageFormat = VK_FORMAT_B8G8R8A8_UNORM; sc.imageColorSpace = VK_COLOR_SPACE_SRGB_NONLINEAR_KHR;
    sc.imageExtent.width = 1280; sc.imageExtent.height = 720; sc.imageArrayLayers = 1; sc.imageUsage = VK_IMAGE_USAGE_TRANSFER_DST_BIT;
    sc.preTransform = cap.currentTransform; sc.compositeAlpha = VK_COMPOSITE_ALPHA_OPAQUE_BIT_KHR; sc.presentMode = VK_PRESENT_MODE_FIFO_KHR; sc.clipped = VK_TRUE;
    VkSwapchainKHR troca; if (vkCreateSwapchainKHR(dev, &sc, NULL, &troca) != VK_SUCCESS) return 5;
    uint32_t ni = 8; VkImage img[8]; vkGetSwapchainImagesKHR(dev, troca, &ni, img);
    VkCommandPoolCreateInfo pci = { VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO }; pci.flags = VK_COMMAND_POOL_CREATE_RESET_COMMAND_BUFFER_BIT; pci.queueFamilyIndex = fam;
    VkCommandPool pool; vkCreateCommandPool(dev, &pci, NULL, &pool);
    VkCommandBufferAllocateInfo ca = { VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO }; ca.commandPool = pool; ca.commandBufferCount = 1;
    VkCommandBuffer cb; vkAllocateCommandBuffers(dev, &ca, &cb);
    VkSemaphoreCreateInfo sei = { VK_STRUCTURE_TYPE_SEMAPHORE_CREATE_INFO }; VkSemaphore pegou, pronto;
    vkCreateSemaphore(dev, &sei, NULL, &pegou); vkCreateSemaphore(dev, &sei, NULL, &pronto);
    int n = 0;
    while (GetTickCount() < ate) {
        bombeia();
        uint32_t idx; if (vkAcquireNextImageKHR(dev, troca, UINT64_MAX, pegou, VK_NULL_HANDLE, &idx) != VK_SUCCESS) break;
        VkCommandBufferBeginInfo bi = { VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO };
        vkResetCommandBuffer(cb, 0); vkBeginCommandBuffer(cb, &bi);
        VkImageMemoryBarrier b = { VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER };
        b.srcQueueFamilyIndex = b.dstQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED; b.image = img[idx];
        b.subresourceRange.aspectMask = VK_IMAGE_ASPECT_COLOR_BIT; b.subresourceRange.levelCount = 1; b.subresourceRange.layerCount = 1;
        b.oldLayout = VK_IMAGE_LAYOUT_UNDEFINED; b.newLayout = VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL; b.dstAccessMask = VK_ACCESS_TRANSFER_WRITE_BIT;
        vkCmdPipelineBarrier(cb, VK_PIPELINE_STAGE_TOP_OF_PIPE_BIT, VK_PIPELINE_STAGE_TRANSFER_BIT, 0, 0, NULL, 0, NULL, 1, &b);
        VkClearColorValue cor = { { 0.1f, 0.3f, 0.8f, 1 } };
        vkCmdClearColorImage(cb, img[idx], VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL, &cor, 1, &b.subresourceRange);
        b.oldLayout = VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL; b.newLayout = VK_IMAGE_LAYOUT_PRESENT_SRC_KHR; b.srcAccessMask = VK_ACCESS_TRANSFER_WRITE_BIT; b.dstAccessMask = 0;
        vkCmdPipelineBarrier(cb, VK_PIPELINE_STAGE_TRANSFER_BIT, VK_PIPELINE_STAGE_BOTTOM_OF_PIPE_BIT, 0, 0, NULL, 0, NULL, 1, &b);
        vkEndCommandBuffer(cb);
        VkPipelineStageFlags est = VK_PIPELINE_STAGE_TRANSFER_BIT;
        VkSubmitInfo sub = { VK_STRUCTURE_TYPE_SUBMIT_INFO }; sub.waitSemaphoreCount = 1; sub.pWaitSemaphores = &pegou; sub.pWaitDstStageMask = &est;
        sub.commandBufferCount = 1; sub.pCommandBuffers = &cb; sub.signalSemaphoreCount = 1; sub.pSignalSemaphores = &pronto;
        vkQueueSubmit(q, 1, &sub, VK_NULL_HANDLE);
        VkPresentInfoKHR pi = { VK_STRUCTURE_TYPE_PRESENT_INFO_KHR }; pi.waitSemaphoreCount = 1; pi.pWaitSemaphores = &pronto; pi.swapchainCount = 1; pi.pSwapchains = &troca; pi.pImageIndices = &idx;
        vkQueuePresentKHR(q, &pi);
        vkQueueWaitIdle(q);
        n++;
    }
    vkDeviceWaitIdle(dev);
    vkDestroySemaphore(dev, pegou, NULL); vkDestroySemaphore(dev, pronto, NULL); vkDestroyCommandPool(dev, pool, NULL);
    vkDestroySwapchainKHR(dev, troca, NULL); vkDestroyDevice(dev, NULL); vkDestroySurfaceKHR(inst, sup, NULL); vkDestroyInstance(inst, NULL);
    printf("vulkan quadros=%d\n", n);
    return 0;
}
#endif

int main(int argc, char **argv) {
    const char *qual = argc > 1 ? argv[1] : "11";
    DWORD ate = GetTickCount() + (argc > 2 ? atoi(argv[2]) : 4) * 1000;
    HWND w = janela(!strcmp(qual, "gl") || !strcmp(qual, "vk"));
    if (getenv("NIWGL_TESTE_ENTRADA")) preparaDInput();
    Sleep(800); // o overlay prepara as trocas numa thread própria
    if (!strcmp(qual, "12")) return d3d12(w, ate);
    if (!strcmp(qual, "9")) return d3d9(w, ate);
    if (!strcmp(qual, "gl")) return opengl(w, ate);
#ifdef COM_VULKAN
    if (!strcmp(qual, "vk")) return vulkan(w, ate);
    // como os jogos da Unity: carrega o Vulkan só para consultar a placa e desenha em Direct3D 11
    if (!strcmp(qual, "11vk")) {
        VkApplicationInfo app = { VK_STRUCTURE_TYPE_APPLICATION_INFO }; app.apiVersion = VK_API_VERSION_1_1;
        VkInstanceCreateInfo ii = { VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO }; ii.pApplicationInfo = &app;
        VkInstance inst;
        if (vkCreateInstance(&ii, NULL, &inst) == VK_SUCCESS) vkDestroyInstance(inst, NULL);
        return d3d11(w, ate);
    }
#endif
    return d3d11(w, ate);
}
