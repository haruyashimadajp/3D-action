// Copyright ProjectGame. All Rights Reserved.

#include "Core/BenchmarkSubsystem.h"

#include "ProjectGame.h"
#include "Engine/Engine.h"
#include "Engine/GameInstance.h"
#include "Engine/GameViewportClient.h"
#include "Engine/World.h"
#include "EngineUtils.h"
#include "GameFramework/Actor.h"
#include "GameFramework/Pawn.h"
#include "GameFramework/PlayerController.h"
#include "HAL/FileManager.h"
#include "HAL/IConsoleManager.h"
#include "HAL/PlatformMisc.h"
#include "HAL/PlatformTime.h"
#include "Misc/App.h"
#include "Misc/CommandLine.h"
#include "Misc/DateTime.h"
#include "Misc/EngineVersion.h"
#include "Misc/FileHelper.h"
#include "Misc/Parse.h"
#include "Misc/Paths.h"
#include "Dom/JsonObject.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonWriter.h"
#include "ContentStreaming.h"
#include "DynamicRHI.h"
#include "RHIStats.h"
#include "RenderTimer.h"
#include "Scalability.h"
#include "UnrealClient.h"
#include "WorldPartition/WorldPartitionSubsystem.h"
#include "ProfilingDebugging/CsvProfiler.h"

#include UE_INLINE_GENERATED_CPP_BY_NAME(BenchmarkSubsystem)

#if !UE_BUILD_SHIPPING
namespace ProjectGameBench
{
	static const FName BenchCamTag(TEXT("BenchCam"));
	static const TCHAR* RunAllCommandName = TEXT("Bench.RunAllCameras");
	static constexpr double SettleSeconds = 3.0;
	static constexpr double SampleSeconds = 5.0;
	static constexpr double ScreenshotTimeoutSeconds = 5.0;
	static constexpr double WaitForWorldTimeoutSeconds = 180.0;
	static constexpr double ReadyGraceSeconds = 1.0;

	/** CVars snapshotted into the JSON so each run documents the exact rendering configuration. */
	static const TCHAR* SnapshotCVars[] = {
		TEXT("r.ScreenPercentage"),
		TEXT("r.AntiAliasingMethod"),
		TEXT("r.TSR.History.UpdateQuality"),
		TEXT("r.TSR.History.ScreenPercentage"),
		TEXT("r.TSR.History.R11G11B10"),
		TEXT("r.TSR.ShadingRejection.Flickering"),
		TEXT("r.TSR.ReprojectionField"),      // 5.8.4 name; "r.TSR.ShadingRejection.ReprojectionField" does not exist
		TEXT("r.TSR.Resurrection"),
		TEXT("r.DynamicGlobalIlluminationMethod"),
		TEXT("r.ReflectionMethod"),
		TEXT("r.Shadow.Virtual.Enable"),
		TEXT("r.Nanite"),
		TEXT("r.DistanceFieldAO"),
		TEXT("r.DistanceFieldShadowing"),
		TEXT("r.SSGI.Quality"),               // r.SSGI.Enable does not exist in 5.8.4
		TEXT("r.SSR.Quality"),
		TEXT("r.Lumen.DiffuseIndirect.Allow"),
		TEXT("r.Lumen.Reflections.Allow"),
		TEXT("r.Lumen.TraceMeshSDFs.Allow"),
		TEXT("r.Lumen.ScreenProbeGather.DownsampleFactor"),
		TEXT("r.Lumen.ScreenProbeGather.TracingOctahedronResolution"),
		TEXT("r.Lumen.ScreenProbeGather.ShortRangeAO.DownsampleFactor"),
		TEXT("r.Lumen.TranslucencyVolume.GridPixelSize"),
		TEXT("r.Streaming.PoolSize"),
		TEXT("r.VolumetricFog"),
		TEXT("r.MotionBlurQuality"),
		TEXT("r.VSync"),
		TEXT("r.FullScreenMode"),
		TEXT("t.MaxFPS"),
		TEXT("sg.ResolutionQuality"),
		TEXT("sg.ViewDistanceQuality"),
		TEXT("sg.AntiAliasingQuality"),
		TEXT("sg.ShadowQuality"),
		TEXT("sg.GlobalIlluminationQuality"),
		TEXT("sg.ReflectionQuality"),
		TEXT("sg.PostProcessQuality"),
		TEXT("sg.TextureQuality"),
		TEXT("sg.EffectsQuality"),
		TEXT("sg.FoliageQuality"),
		TEXT("sg.ShadingQuality"),
	};

	/** True if the CVar's current value was set at DeviceProfile priority or higher (e.g. -ForceDPCVars / -dpcvars). */
	static bool IsPinnedByUser(const TCHAR* Name)
	{
		const IConsoleVariable* CVar = IConsoleManager::Get().FindConsoleVariable(Name);
		return CVar && (CVar->GetFlags() & ECVF_SetByMask) >= ECVF_SetByDeviceProfile;
	}

	static double Percentile(TArray<double> Values, double Pct)
	{
		if (Values.Num() == 0)
		{
			return 0.0;
		}
		Values.Sort();
		const int32 Index = FMath::Clamp(FMath::CeilToInt32(Pct * Values.Num()) - 1, 0, Values.Num() - 1);
		return Values[Index];
	}

	static double Average(const TArray<double>& Values)
	{
		double Sum = 0.0;
		for (double V : Values)
		{
			Sum += V;
		}
		return Values.Num() > 0 ? Sum / Values.Num() : 0.0;
	}

	static FString SanitizeForFile(const FString& In)
	{
		FString Out = In;
		for (TCHAR& C : Out)
		{
			if (!FChar::IsAlnum(C) && C != TEXT('_') && C != TEXT('-'))
			{
				C = TEXT('_');
			}
		}
		return Out;
	}

	/** Stable camera key: first tag starting with "CAM_Bench" (survives cooking), else the object name. */
	static FString GetCameraKey(const AActor* Actor)
	{
		for (const FName& Tag : Actor->Tags)
		{
			const FString TagString = Tag.ToString();
			if (TagString.StartsWith(TEXT("CAM_Bench")))
			{
				return TagString;
			}
		}
		return Actor->GetName();
	}
}
#endif // !UE_BUILD_SHIPPING

bool UBenchmarkSubsystem::ShouldCreateSubsystem(UObject* Outer) const
{
#if UE_BUILD_SHIPPING
	return false;
#else
	return !IsRunningCommandlet() && !IsRunningDedicatedServer();
#endif
}

void UBenchmarkSubsystem::Initialize(FSubsystemCollectionBase& Collection)
{
	Super::Initialize(Collection);

#if !UE_BUILD_SHIPPING
	IConsoleManager& ConsoleManager = IConsoleManager::Get();
	// Only one owner of the global command (multiple PIE game instances may exist).
	if (ConsoleManager.FindConsoleObject(ProjectGameBench::RunAllCommandName) == nullptr)
	{
		RunAllCommand = ConsoleManager.RegisterConsoleCommand(
			ProjectGameBench::RunAllCommandName,
			TEXT("Runs the fixed-camera benchmark over all actors tagged 'BenchCam' and writes JSON/CSV/PNG to Saved/Benchmarks."),
			FConsoleCommandDelegate::CreateUObject(this, &UBenchmarkSubsystem::RunAllCameras),
			ECVF_Default);
	}

	const TCHAR* CmdLine = FCommandLine::Get();
	bAutoExit = FParse::Param(CmdLine, TEXT("BenchAutoExit"));
	if (!FParse::Value(CmdLine, TEXT("BenchConfig="), ConfigLabel))
	{
		ConfigLabel = TEXT("Default");
	}

	TickerHandle = FTSTicker::GetCoreTicker().AddTicker(FTickerDelegate::CreateUObject(this, &UBenchmarkSubsystem::Tick));

	if (FParse::Param(CmdLine, TEXT("BenchRunAll")))
	{
		bAutoRunPending = true;
		Phase = EPhase::WaitingForWorld;
		WaitStartSeconds = FPlatformTime::Seconds();
		UE_LOG(LogProjectGame, Log, TEXT("[Bench] -BenchRunAll detected (Config=%s, AutoExit=%d). Waiting for world BeginPlay + local PlayerController/Pawn."),
			*ConfigLabel, bAutoExit ? 1 : 0);
	}
#endif
}

void UBenchmarkSubsystem::Deinitialize()
{
#if !UE_BUILD_SHIPPING
	if (TickerHandle.IsValid())
	{
		FTSTicker::RemoveTicker(TickerHandle);
		TickerHandle.Reset();
	}
	if (UWorld* World = BoundWorld.Get())
	{
		World->OnWorldBeginPlay.Remove(WorldBeginPlayHandle);
	}
	if (RunAllCommand)
	{
		IConsoleManager::Get().UnregisterConsoleObject(RunAllCommand);
		RunAllCommand = nullptr;
	}
#if CSV_PROFILER
	if (Phase == EPhase::Sampling && FCsvProfiler::Get()->IsCapturing())
	{
		FCsvProfiler::Get()->EndCapture();
	}
#endif
	Phase = EPhase::Idle;
#endif

	Super::Deinitialize();
}

bool UBenchmarkSubsystem::IsRunning() const
{
#if !UE_BUILD_SHIPPING
	return Phase == EPhase::Settling || Phase == EPhase::Sampling || Phase == EPhase::Screenshot;
#else
	return false;
#endif
}

void UBenchmarkSubsystem::RunAllCameras()
{
#if !UE_BUILD_SHIPPING
	if (IsRunning())
	{
		UE_LOG(LogProjectGame, Warning, TEXT("[Bench] Run already in progress; ignoring request."));
		return;
	}
	UWorld* World = GetGameInstance() ? GetGameInstance()->GetWorld() : nullptr;
	if (!World || !World->HasBegunPlay())
	{
		UE_LOG(LogProjectGame, Warning, TEXT("[Bench] World not ready; deferring until BeginPlay + local player init."));
		bAutoRunPending = true;
		Phase = EPhase::WaitingForWorld;
		WaitStartSeconds = FPlatformTime::Seconds();
		return;
	}
	BeginRun(World);
#endif
}

#if !UE_BUILD_SHIPPING

void UBenchmarkSubsystem::HandleWorldBeginPlay()
{
	bWorldBeganPlay = true;
	UE_LOG(LogProjectGame, Log, TEXT("[Bench] UWorld::OnWorldBeginPlay received."));
}

bool UBenchmarkSubsystem::IsLocalPlayerReady(UWorld* World) const
{
	APlayerController* PC = World ? World->GetFirstPlayerController() : nullptr;
	return PC && PC->IsLocalController() && PC->GetPawn() != nullptr && PC->PlayerCameraManager != nullptr;
}

bool UBenchmarkSubsystem::IsWorldPartitionStreamingReady(UWorld* World) const
{
	if (!World || !World->GetWorldPartition())
	{
		return true; // Not a World Partition map.
	}
	const UWorldPartitionSubsystem* WPSubsystem = World->GetSubsystem<UWorldPartitionSubsystem>();
	return !WPSubsystem || WPSubsystem->IsStreamingCompleted();
}

bool UBenchmarkSubsystem::Tick(float DeltaTime)
{
	const double Now = FPlatformTime::Seconds();

	switch (Phase)
	{
	case EPhase::Idle:
		break;

	case EPhase::WaitingForWorld:
	{
		UWorld* World = GetGameInstance() ? GetGameInstance()->GetWorld() : nullptr;
		if (World && BoundWorld.Get() != World)
		{
			if (UWorld* OldWorld = BoundWorld.Get())
			{
				OldWorld->OnWorldBeginPlay.Remove(WorldBeginPlayHandle);
			}
			BoundWorld = World;
			bWorldBeganPlay = World->HasBegunPlay();
			WorldBeginPlayHandle = World->OnWorldBeginPlay.AddUObject(this, &UBenchmarkSubsystem::HandleWorldBeginPlay);
			ReadySinceSeconds = -1.0;
		}

		const bool bReady = World && bWorldBeganPlay && IsLocalPlayerReady(World) && IsWorldPartitionStreamingReady(World);
		if (bReady)
		{
			if (ReadySinceSeconds < 0.0)
			{
				ReadySinceSeconds = Now;
			}
			else if (Now - ReadySinceSeconds >= ProjectGameBench::ReadyGraceSeconds && bAutoRunPending)
			{
				bAutoRunPending = false;
				BeginRun(World);
			}
		}
		else
		{
			ReadySinceSeconds = -1.0;
			if (Now - WaitStartSeconds > ProjectGameBench::WaitForWorldTimeoutSeconds)
			{
				FailRun(TEXT("Timed out waiting for world BeginPlay / local PlayerController + Pawn."));
			}
		}
		break;
	}

	case EPhase::Settling:
		if (Now - PhaseStartSeconds >= ProjectGameBench::SettleSeconds)
		{
			BeginSampling();
		}
		break;

	case EPhase::Sampling:
	{
		const double FrameMs = FApp::GetDeltaTime() * 1000.0;
		const double GPUMs = FPlatformTime::ToMilliseconds(RHIGetGPUFrameCycles(0));
		FrameTimesMs.Add(FrameMs);
		GPUTimesMs.Add(GPUMs);
		SumGameThreadMs += FPlatformTime::ToMilliseconds(GGameThreadTime);
		SumRenderThreadMs += FPlatformTime::ToMilliseconds(GRenderThreadTime);
		SumDrawCalls += GNumDrawCallsRHI[0];
		if (Now - PhaseStartSeconds >= ProjectGameBench::SampleSeconds)
		{
			SampleWallSeconds = Now - PhaseStartSeconds;
			FinishSampling();
		}
		break;
	}

	case EPhase::Screenshot:
		if (!FScreenshotRequest::IsScreenshotRequested() || Now - PhaseStartSeconds > ProjectGameBench::ScreenshotTimeoutSeconds)
		{
			AdvanceOrFinish();
		}
		break;
	}

	return true;
}

void UBenchmarkSubsystem::ApplyBenchmarkSettings()
{
	// High (Reference 60 FPS) scalability. CVars passed with -ForceDPCVars= (SetByCommandline) keep precedence
	// over SetByScalability, so per-config overrides (e.g. r.ScreenPercentage) survive this call.
	// SetQualityLevels(..., bForce=true) writes with SetWithCurrentPriority (Scalability.cpp), which would overwrite
	// scalability groups pinned on the command line (e.g. -ForceDPCVars=sg.GlobalIlluminationQuality=1). Start from
	// High (2) and restore every group whose sg.* CVar is pinned at DeviceProfile priority or higher.
	const Scalability::FQualityLevels Current = Scalability::GetQualityLevels();
	Scalability::FQualityLevels Levels = Current;
	Levels.SetFromSingleQualityLevel(2);
	using ProjectGameBench::IsPinnedByUser;
	if (IsPinnedByUser(TEXT("sg.ResolutionQuality")))         { Levels.ResolutionQuality = Current.ResolutionQuality; }
	if (IsPinnedByUser(TEXT("sg.ViewDistanceQuality")))       { Levels.ViewDistanceQuality = Current.ViewDistanceQuality; }
	if (IsPinnedByUser(TEXT("sg.AntiAliasingQuality")))       { Levels.AntiAliasingQuality = Current.AntiAliasingQuality; }
	if (IsPinnedByUser(TEXT("sg.ShadowQuality")))             { Levels.ShadowQuality = Current.ShadowQuality; }
	if (IsPinnedByUser(TEXT("sg.GlobalIlluminationQuality"))) { Levels.GlobalIlluminationQuality = Current.GlobalIlluminationQuality; }
	if (IsPinnedByUser(TEXT("sg.ReflectionQuality")))         { Levels.ReflectionQuality = Current.ReflectionQuality; }
	if (IsPinnedByUser(TEXT("sg.PostProcessQuality")))        { Levels.PostProcessQuality = Current.PostProcessQuality; }
	if (IsPinnedByUser(TEXT("sg.TextureQuality")))            { Levels.TextureQuality = Current.TextureQuality; }
	if (IsPinnedByUser(TEXT("sg.EffectsQuality")))            { Levels.EffectsQuality = Current.EffectsQuality; }
	if (IsPinnedByUser(TEXT("sg.FoliageQuality")))            { Levels.FoliageQuality = Current.FoliageQuality; }
	if (IsPinnedByUser(TEXT("sg.ShadingQuality")))            { Levels.ShadingQuality = Current.ShadingQuality; }
	if (IsPinnedByUser(TEXT("sg.LandscapeQuality")))          { Levels.LandscapeQuality = Current.LandscapeQuality; }
	Scalability::SetQualityLevels(Levels, true);

	IConsoleManager& CM = IConsoleManager::Get();
	auto SetCVar = [&CM](const TCHAR* Name, int32 Value)
	{
		if (IConsoleVariable* CVar = CM.FindConsoleVariable(Name))
		{
			CVar->Set(Value, ECVF_SetByCode);
		}
		else
		{
			UE_LOG(LogProjectGame, Warning, TEXT("[Bench] CVar %s not found in this build."), Name);
		}
	};
	// NOTE: r.GPUStatsEnabled does not exist in UE 5.8.4 (verified in Step 0.1); GPU timing is always
	// collected via RHIGetGPUFrameCycles(). r.GPUCsvStatsEnabled adds per-pass GPU timings to the CSV.
	SetCVar(TEXT("r.GPUCsvStatsEnabled"), 1);
	// Uncapped measurement so GPU/P99 timings are not quantized by display vsync.
	SetCVar(TEXT("r.VSync"), 0);
	SetCVar(TEXT("t.MaxFPS"), 0);
}

FString UBenchmarkSubsystem::GetOutputDir() const
{
	FString OutDir;
	if (!FParse::Value(FCommandLine::Get(), TEXT("BenchOutDir="), OutDir) || OutDir.IsEmpty())
	{
		OutDir = FPaths::Combine(FPaths::ProjectSavedDir(), TEXT("Benchmarks"));
	}
	OutDir = FPaths::ConvertRelativePathToFull(OutDir);
	IFileManager::Get().MakeDirectory(*OutDir, true);
	return OutDir;
}

void UBenchmarkSubsystem::BeginRun(UWorld* World)
{
	Cameras.Reset();
	CameraNames.Reset();
	Results.Reset();

	TArray<AActor*> Found;
	for (TActorIterator<AActor> It(World); It; ++It)
	{
		if (It->ActorHasTag(ProjectGameBench::BenchCamTag))
		{
			Found.Add(*It);
		}
	}
	Found.Sort([](const AActor& A, const AActor& B)
	{
		return ProjectGameBench::GetCameraKey(&A) < ProjectGameBench::GetCameraKey(&B);
	});

	if (Found.Num() == 0)
	{
		FailRun(TEXT("No actors tagged 'BenchCam' found in the current world."));
		return;
	}

	for (AActor* Actor : Found)
	{
		Cameras.Add(Actor);
		CameraNames.Add(ProjectGameBench::GetCameraKey(Actor));
	}

	RunId = FString::Printf(TEXT("%s_%s"), *ProjectGameBench::SanitizeForFile(ConfigLabel), *FDateTime::UtcNow().ToString(TEXT("%Y%m%d-%H%M%S")));
	ApplyBenchmarkSettings();

	UE_LOG(LogProjectGame, Log, TEXT("[Bench] Run %s starting over %d camera(s): %s"), *RunId, CameraNames.Num(), *FString::Join(CameraNames, TEXT(", ")));
	BeginCamera(0);
}

void UBenchmarkSubsystem::BeginCamera(int32 Index)
{
	CameraIndex = Index;
	AActor* Camera = Cameras.IsValidIndex(Index) ? Cameras[Index].Get() : nullptr;
	UWorld* World = GetGameInstance() ? GetGameInstance()->GetWorld() : nullptr;
	APlayerController* PC = World ? World->GetFirstPlayerController() : nullptr;
	if (!Camera || !PC)
	{
		FailRun(FString::Printf(TEXT("Camera %d or local PlayerController became invalid."), Index));
		return;
	}

	PC->SetViewTargetWithBlend(Camera, 0.f);
	Phase = EPhase::Settling;
	PhaseStartSeconds = FPlatformTime::Seconds();
	UE_LOG(LogProjectGame, Log, TEXT("[Bench] Camera %d/%d '%s': settling %.1fs."), Index + 1, Cameras.Num(), *CameraNames[Index], ProjectGameBench::SettleSeconds);
}

void UBenchmarkSubsystem::BeginSampling()
{
	FrameTimesMs.Reset();
	GPUTimesMs.Reset();
	SumGameThreadMs = 0.0;
	SumRenderThreadMs = 0.0;
	SumDrawCalls = 0.0;
	SampleWallSeconds = 0.0;

#if CSV_PROFILER
	if (!FCsvProfiler::Get()->IsCapturing())
	{
		const FString CsvName = FString::Printf(TEXT("Bench_%s_%s.csv"), *RunId, *ProjectGameBench::SanitizeForFile(CameraNames[CameraIndex]));
		FCsvProfiler::Get()->BeginCapture(-1, GetOutputDir(), CsvName);
	}
#endif

	Phase = EPhase::Sampling;
	PhaseStartSeconds = FPlatformTime::Seconds();
}

void UBenchmarkSubsystem::FinishSampling()
{
	FCameraResult Result;
	Result.CameraName = CameraNames[CameraIndex];

#if CSV_PROFILER
	if (FCsvProfiler::Get()->IsCapturing())
	{
		FCsvProfiler::Get()->EndCapture();
		Result.CsvPath = FPaths::Combine(GetOutputDir(), FString::Printf(TEXT("Bench_%s_%s.csv"), *RunId, *ProjectGameBench::SanitizeForFile(Result.CameraName)));
	}
#endif

	if (GEngine && GEngine->GameViewport && GEngine->GameViewport->Viewport)
	{
		Result.ViewportResXY = GEngine->GameViewport->Viewport->GetSizeXY();
	}
	if (IConsoleVariable* SP = IConsoleManager::Get().FindConsoleVariable(TEXT("r.ScreenPercentage")))
	{
		Result.ScreenPercentage = SP->GetFloat();
	}

	const int32 N = FrameTimesMs.Num();
	Result.NumFrames = N;
	Result.AvgFrameTimeMs = ProjectGameBench::Average(FrameTimesMs);
	Result.AvgFPS = SampleWallSeconds > 0.0 ? N / SampleWallSeconds : 0.0;
	Result.P99FrameTimeMs = ProjectGameBench::Percentile(FrameTimesMs, 0.99);
	Result.AvgGPUMs = ProjectGameBench::Average(GPUTimesMs);
	Result.P99GPUMs = ProjectGameBench::Percentile(GPUTimesMs, 0.99);
	Result.AvgGameThreadMs = N > 0 ? SumGameThreadMs / N : 0.0;
	Result.AvgRenderThreadMs = N > 0 ? SumRenderThreadMs / N : 0.0;
	Result.AvgDrawCalls = N > 0 ? SumDrawCalls / N : 0.0;
	// UE 5.8.4 Metal RHI does not publish per-draw stats (GNumDrawCallsRHI and CSV DrawCall/* stay 0), so a zero
	// sum means "not measured", not "zero draws". Reported as null + DrawCallsAvailable=false.
	Result.bDrawCallsAvailable = SumDrawCalls > 0.0;
	Result.StreamingPoolMB = double(IStreamingManager::Get().GetRenderAssetStreamingManager().GetPoolSize()) / (1024.0 * 1024.0);

	const FString ShotPath = FPaths::Combine(GetOutputDir(), FString::Printf(TEXT("Bench_%s_%s.png"), *RunId, *ProjectGameBench::SanitizeForFile(Result.CameraName)));
	FScreenshotRequest::RequestScreenshot(ShotPath, /*bShowUI*/ false, /*bAddFilenameSuffix*/ false);
	Result.ScreenshotPath = ShotPath;

	UE_LOG(LogProjectGame, Log, TEXT("[Bench] %s: Res=%dx%d SP=%.0f AvgFPS=%.2f P99=%.2fms GT=%.2fms RT=%.2fms GPU=%.2fms DC=%.0f%s Pool=%.0fMB Frames=%d"),
		*Result.CameraName, Result.ViewportResXY.X, Result.ViewportResXY.Y, Result.ScreenPercentage, Result.AvgFPS, Result.P99FrameTimeMs,
		Result.AvgGameThreadMs, Result.AvgRenderThreadMs, Result.AvgGPUMs, Result.AvgDrawCalls, Result.bDrawCallsAvailable ? TEXT("") : TEXT("(n/a)"), Result.StreamingPoolMB, Result.NumFrames);

	Results.Add(MoveTemp(Result));
	Phase = EPhase::Screenshot;
	PhaseStartSeconds = FPlatformTime::Seconds();
}

void UBenchmarkSubsystem::AdvanceOrFinish()
{
	if (CameraIndex + 1 < Cameras.Num())
	{
		BeginCamera(CameraIndex + 1);
		return;
	}

	WriteSummary();
	Phase = EPhase::Idle;
	if (bAutoExit)
	{
		UE_LOG(LogProjectGame, Log, TEXT("[Bench] -BenchAutoExit: requesting clean exit."));
		FPlatformMisc::RequestExit(false, TEXT("UBenchmarkSubsystem"));
	}
}

void UBenchmarkSubsystem::WriteSummary()
{
	TSharedRef<FJsonObject> Root = MakeShared<FJsonObject>();
	Root->SetStringField(TEXT("RunId"), RunId);
	Root->SetStringField(TEXT("Config"), ConfigLabel);
	Root->SetStringField(TEXT("EngineVersion"), FEngineVersion::Current().ToString());
	Root->SetStringField(TEXT("Platform"), ANSI_TO_TCHAR(FPlatformProperties::IniPlatformName()));
	Root->SetStringField(TEXT("BuildConfiguration"), LexToString(FApp::GetBuildConfiguration()));
	Root->SetStringField(TEXT("RHI"), GDynamicRHI ? FString(GDynamicRHI->GetName()) : FString());
	Root->SetStringField(TEXT("TimestampUtc"), FDateTime::UtcNow().ToIso8601());
	Root->SetStringField(TEXT("CommandLine"), FCommandLine::Get());
	Root->SetNumberField(TEXT("SettleSeconds"), ProjectGameBench::SettleSeconds);
	Root->SetNumberField(TEXT("SampleSeconds"), ProjectGameBench::SampleSeconds);

	TSharedRef<FJsonObject> CVars = MakeShared<FJsonObject>();
	for (const TCHAR* Name : ProjectGameBench::SnapshotCVars)
	{
		if (IConsoleVariable* CVar = IConsoleManager::Get().FindConsoleVariable(Name))
		{
			CVars->SetStringField(Name, CVar->GetString());
		}
	}
	Root->SetObjectField(TEXT("CVars"), CVars);
	TSharedRef<FJsonObject> CVarSetBy = MakeShared<FJsonObject>();
	for (const TCHAR* Name : ProjectGameBench::SnapshotCVars)
	{
		if (IConsoleVariable* CVar = IConsoleManager::Get().FindConsoleVariable(Name))
		{
			CVarSetBy->SetStringField(Name, GetConsoleVariableSetByName(CVar->GetFlags()));
		}
	}
	Root->SetObjectField(TEXT("CVarSetBy"), CVarSetBy);

	TArray<TSharedPtr<FJsonValue>> CamArray;
	for (const FCameraResult& R : Results)
	{
		TSharedRef<FJsonObject> Obj = MakeShared<FJsonObject>();
		Obj->SetStringField(TEXT("CameraName"), R.CameraName);
		Obj->SetStringField(TEXT("ViewportResXY"), FString::Printf(TEXT("%dx%d"), R.ViewportResXY.X, R.ViewportResXY.Y));
		Obj->SetNumberField(TEXT("ScreenPercentage"), R.ScreenPercentage);
		Obj->SetNumberField(TEXT("AvgFPS"), R.AvgFPS);
		Obj->SetNumberField(TEXT("AvgFrameTimeMs"), R.AvgFrameTimeMs);
		Obj->SetNumberField(TEXT("P99FrameTimeMs"), R.P99FrameTimeMs);
		Obj->SetNumberField(TEXT("AvgGameThreadMs"), R.AvgGameThreadMs);
		Obj->SetNumberField(TEXT("AvgRenderThreadMs"), R.AvgRenderThreadMs);
		Obj->SetNumberField(TEXT("AvgGPUMs"), R.AvgGPUMs);
		Obj->SetNumberField(TEXT("P99GPUMs"), R.P99GPUMs);
		if (R.bDrawCallsAvailable)
		{
			Obj->SetNumberField(TEXT("AvgDrawCalls"), R.AvgDrawCalls);
		}
		else
		{
			Obj->SetField(TEXT("AvgDrawCalls"), MakeShared<FJsonValueNull>());
		}
		Obj->SetBoolField(TEXT("DrawCallsAvailable"), R.bDrawCallsAvailable);
		Obj->SetNumberField(TEXT("StreamingPoolMB"), R.StreamingPoolMB);
		Obj->SetNumberField(TEXT("NumFrames"), R.NumFrames);
		Obj->SetStringField(TEXT("Screenshot"), R.ScreenshotPath);
		Obj->SetStringField(TEXT("Csv"), R.CsvPath);
		CamArray.Add(MakeShared<FJsonValueObject>(Obj));
	}
	Root->SetArrayField(TEXT("Cameras"), CamArray);

	FString Json;
	const TSharedRef<TJsonWriter<>> Writer = TJsonWriterFactory<>::Create(&Json);
	FJsonSerializer::Serialize(Root, Writer);

	const FString Path = FPaths::Combine(GetOutputDir(), FString::Printf(TEXT("Bench_%s.json"), *RunId));
	if (FFileHelper::SaveStringToFile(Json, *Path))
	{
		UE_LOG(LogProjectGame, Log, TEXT("[Bench] Summary written: %s"), *Path);
	}
	else
	{
		UE_LOG(LogProjectGame, Error, TEXT("[Bench] Failed to write summary: %s"), *Path);
	}
}

void UBenchmarkSubsystem::FailRun(const FString& Reason)
{
	UE_LOG(LogProjectGame, Error, TEXT("[Bench] FAILED: %s"), *Reason);
#if CSV_PROFILER
	if (FCsvProfiler::Get()->IsCapturing())
	{
		FCsvProfiler::Get()->EndCapture();
	}
#endif
	Phase = EPhase::Idle;
	bAutoRunPending = false;
	if (bAutoExit)
	{
		FPlatformMisc::RequestExitWithStatus(false, 3, TEXT("UBenchmarkSubsystem::FailRun"));
	}
}

#endif // !UE_BUILD_SHIPPING
