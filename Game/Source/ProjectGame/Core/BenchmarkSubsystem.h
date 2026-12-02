// Copyright ProjectGame. All Rights Reserved.

#pragma once

#include "CoreMinimal.h"
#include "Subsystems/GameInstanceSubsystem.h"
#include "Containers/Ticker.h"
#include "BenchmarkSubsystem.generated.h"

class AActor;
class UWorld;
class IConsoleObject;

/**
 * Runtime fixed-camera benchmark (TDD-001 §8.1, RND-001 §3/§6). Compiled into Development builds and
 * inert in Shipping (ShouldCreateSubsystem returns false and all logic is under !UE_BUILD_SHIPPING).
 *
 * Entry points:
 *  - Console:  Bench.RunAllCameras             (also UProjectCheatManager::BenchRunAllCameras)
 *  - CLI:      -BenchRunAll [-BenchAutoExit] [-BenchConfig=<Label>] [-BenchOutDir=<AbsPath>]
 *              The CLI run starts only after UWorld::OnWorldBeginPlay has fired AND an FTSTicker poll sees the
 *              local APlayerController + APawn initialized (avoids -ExecCmds startup races).
 *
 * Per BenchCam-tagged actor (sorted by its CAM_Bench_* tag, else object name):
 *   settle 3.0 s -> sample 5.0 s (C++ accumulation + parallel FCsvProfiler capture) -> screenshot.
 * Writes one deterministic JSON summary per run into <BenchOutDir> (default: <ProjectSaved>/Benchmarks/).
 */
UCLASS()
class PROJECTGAME_API UBenchmarkSubsystem : public UGameInstanceSubsystem
{
	GENERATED_BODY()

public:
	virtual bool ShouldCreateSubsystem(UObject* Outer) const override;
	virtual void Initialize(FSubsystemCollectionBase& Collection) override;
	virtual void Deinitialize() override;

	/** Starts a benchmark pass over all BenchCam actors in the current game world. No-op if already running. */
	UFUNCTION(BlueprintCallable, Category = "Benchmark")
	void RunAllCameras();

	UFUNCTION(BlueprintPure, Category = "Benchmark")
	bool IsRunning() const;

private:
#if !UE_BUILD_SHIPPING
	enum class EPhase : uint8
	{
		Idle,
		WaitingForWorld,
		Settling,
		Sampling,
		Screenshot,
	};

	struct FCameraResult
	{
		FString CameraName;
		FIntPoint ViewportResXY = FIntPoint::ZeroValue;
		float ScreenPercentage = 0.f;
		double AvgFPS = 0.0;
		double AvgFrameTimeMs = 0.0;
		double P99FrameTimeMs = 0.0;
		double AvgGameThreadMs = 0.0;
		double AvgRenderThreadMs = 0.0;
		double AvgGPUMs = 0.0;
		double P99GPUMs = 0.0;
		double AvgDrawCalls = 0.0;
		bool bDrawCallsAvailable = false;
		double StreamingPoolMB = 0.0;
		int32 NumFrames = 0;
		FString ScreenshotPath;
		FString CsvPath;
	};

	bool Tick(float DeltaTime);
	void HandleWorldBeginPlay();
	bool IsLocalPlayerReady(UWorld* World) const;
	bool IsWorldPartitionStreamingReady(UWorld* World) const;
	void BeginRun(UWorld* World);
	void BeginCamera(int32 Index);
	void BeginSampling();
	void FinishSampling();
	void AdvanceOrFinish();
	void WriteSummary();
	void FailRun(const FString& Reason);
	void ApplyBenchmarkSettings();
	FString GetOutputDir() const;

	FTSTicker::FDelegateHandle TickerHandle;
	IConsoleObject* RunAllCommand = nullptr;

	EPhase Phase = EPhase::Idle;
	bool bAutoRunPending = false;
	bool bAutoExit = false;
	bool bWorldBeganPlay = false;
	TWeakObjectPtr<UWorld> BoundWorld;
	FDelegateHandle WorldBeginPlayHandle;
	double WaitStartSeconds = 0.0;
	double ReadySinceSeconds = -1.0;

	FString ConfigLabel;
	FString RunId;
	TArray<TWeakObjectPtr<AActor>> Cameras;
	TArray<FString> CameraNames;
	int32 CameraIndex = INDEX_NONE;
	double PhaseStartSeconds = 0.0;

	// Per-camera sample buffers
	TArray<double> FrameTimesMs;
	TArray<double> GPUTimesMs;
	double SumGameThreadMs = 0.0;
	double SumRenderThreadMs = 0.0;
	double SumDrawCalls = 0.0;
	double SampleWallSeconds = 0.0;

	TArray<FCameraResult> Results;
#endif
};
